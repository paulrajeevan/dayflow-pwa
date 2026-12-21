import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { config } from '../config.js';
import { cleanupExpiredAuthRows, db, ensureUserSettings, type UserRow } from '../db/database.js';
import {
  clearSessionCookie,
  createSession,
  getAuthenticatedUser,
  requireAuth,
  setSessionCookie,
} from '../auth/middleware.js';

export const authRouter = Router();

interface PasskeyRow {
  id: string;
  user_id: string;
  name: string;
  public_key: Uint8Array;
  counter: number;
  device_type: string | null;
  backed_up: number;
  transports: string | null;
  created_at: string;
  last_used_at: string | null;
}

function getRpParams(req: Request): { rpID: string; origin: string } {
  const originHeader = req.get('origin');
  let origin = config.rpOrigin || originHeader || config.clientUrl;
  let rpID = config.rpId;

  if (!rpID) {
    try {
      rpID = new URL(origin).hostname;
    } catch {
      rpID = req.hostname || 'localhost';
      origin = `http://${rpID}`;
    }
  }

  return { rpID, origin };
}

function parseTransports(raw: string | null): AuthenticatorTransportFuture[] | undefined {
  if (!raw) return undefined;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as AuthenticatorTransportFuture[]) : undefined;
  } catch {
    return undefined;
  }
}

function getPrimaryUser(): UserRow | undefined {
  return db.prepare('SELECT * FROM users ORDER BY created_at ASC LIMIT 1').get() as
    | UserRow
    | undefined;
}

function storeChallenge(purpose: 'register' | 'login', challenge: string, userId?: string): string {
  cleanupExpiredAuthRows();
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  db.prepare(
    'INSERT INTO challenges (id, user_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, userId ?? null, purpose, challenge, expiresAt);
  return id;
}

function consumeChallenge(id: string, purpose: 'register' | 'login') {
  const row = db
    .prepare('SELECT * FROM challenges WHERE id = ? AND purpose = ?')
    .get(id, purpose) as
    | { id: string; user_id: string | null; challenge: string; expires_at: string }
    | undefined;
  if (!row) return null;
  db.prepare('DELETE FROM challenges WHERE id = ?').run(id);
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

authRouter.get('/status', (req, res) => {
  cleanupExpiredAuthRows();
  const primaryUser = getPrimaryUser();
  const authUser = getAuthenticatedUser(req);
  const passkeyCount = (
    db.prepare('SELECT COUNT(*) as count FROM passkeys').get() as { count: number }
  ).count;

  res.json({
    initialized: Boolean(primaryUser && passkeyCount > 0),
    authenticated: Boolean(authUser),
    passkeyCount,
    user: authUser
      ? {
          id: authUser.id,
          displayName: authUser.display_name,
          email: authUser.email,
        }
      : null,
  });
});

authRouter.post('/register/options', async (req, res, next) => {
  try {
    const schema = z.object({
      displayName: z.string().trim().min(1).max(60).optional(),
      passkeyName: z.string().trim().min(1).max(60).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid registration input.' });
      return;
    }

    const primaryUser = getPrimaryUser();
    const authUser = getAuthenticatedUser(req);

    // Only allow unauthenticated registration during initial setup (zero users/passkeys).
    const existingPasskeyCount = (
      db.prepare('SELECT COUNT(*) as count FROM passkeys').get() as { count: number }
    ).count;

    if (primaryUser && existingPasskeyCount > 0 && !authUser) {
      res.status(403).json({
        error: 'Passkey already configured. Unlock with your existing passkey to add another device.',
      });
      return;
    }

    const targetUser: { id: string; displayName: string; userName: string } = authUser
      ? {
          id: authUser.id,
          displayName: authUser.display_name,
          userName: authUser.email || authUser.display_name,
        }
      : primaryUser
      ? {
          id: primaryUser.id,
          displayName: parsed.data.displayName || primaryUser.display_name,
          userName: primaryUser.email || primaryUser.display_name,
        }
      : {
          id: crypto.randomUUID(),
          displayName: parsed.data.displayName || 'DayFlow Owner',
          userName: parsed.data.displayName || 'DayFlow Owner',
        };

    const existingCreds = (
      db.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').all(targetUser.id) as Array<{
        id: string;
        transports: string | null;
      }>
    ).map((c) => ({
      id: c.id,
      transports: parseTransports(c.transports),
    }));

    const { rpID } = getRpParams(req);
    const options = await generateRegistrationOptions({
      rpName: config.rpName,
      rpID,
      userName: targetUser.userName,
      userDisplayName: targetUser.displayName,
      userID: new TextEncoder().encode(targetUser.id),
      attestationType: 'none',
      excludeCredentials: existingCreds,
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    const challengeId = storeChallenge('register', options.challenge, targetUser.id);
    res.json({
      challengeId,
      options,
      displayName: targetUser.displayName,
      passkeyName: parsed.data.passkeyName || 'Primary Device',
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/register/verify', async (req, res, next) => {
  try {
    const schema = z.object({
      challengeId: z.string().min(1),
      response: z.any(),
      displayName: z.string().trim().min(1).max(60).optional(),
      passkeyName: z.string().trim().min(1).max(60).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verification payload.' });
      return;
    }

    const stored = consumeChallenge(parsed.data.challengeId, 'register');
    if (!stored || !stored.user_id) {
      res.status(400).json({ error: 'Registration challenge expired. Please try again.' });
      return;
    }

    const { rpID, origin } = getRpParams(req);
    const verification = await verifyRegistrationResponse({
      response: parsed.data.response,
      expectedChallenge: stored.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      res.status(400).json({ error: 'Passkey verification failed.' });
      return;
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const now = new Date().toISOString();

    let user = db.prepare('SELECT * FROM users WHERE id = ?').get(stored.user_id) as
      | UserRow
      | undefined;
    if (!user) {
      const displayName = parsed.data.displayName || 'DayFlow Owner';
      db.prepare(
        'INSERT INTO users (id, display_name, email, created_at) VALUES (?, ?, NULL, ?)'
      ).run(stored.user_id, displayName, now);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(stored.user_id) as unknown as UserRow;
    }

    ensureUserSettings(user.id);

    const passkeyName = parsed.data.passkeyName || `Passkey (${new Date().toLocaleDateString()})`;
    db.prepare(
      `INSERT INTO passkeys (id, user_id, name, public_key, counter, device_type, backed_up, transports, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      credential.id,
      user.id,
      passkeyName,
      credential.publicKey,
      credential.counter,
      credentialDeviceType,
      credentialBackedUp ? 1 : 0,
      JSON.stringify(credential.transports || []),
      now,
      now
    );

    const session = createSession(user.id);
    setSessionCookie(res, session.token, session.expiresAt);

    res.json({
      verified: true,
      user: {
        id: user.id,
        displayName: user.display_name,
        email: user.email,
      },
      passkey: {
        id: credential.id,
        name: passkeyName,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        createdAt: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login/options', async (req, res, next) => {
  try {
    const primaryUser = getPrimaryUser();
    if (!primaryUser) {
      res.status(400).json({ error: 'No account found. Create your first passkey.' });
      return;
    }

    const passkeys = db
      .prepare('SELECT id, transports FROM passkeys WHERE user_id = ?')
      .all(primaryUser.id) as Array<{ id: string; transports: string | null }>;

    if (!passkeys.length) {
      res.status(400).json({ error: 'No passkeys registered. Create your first passkey.' });
      return;
    }

    const { rpID } = getRpParams(req);
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
      allowCredentials: passkeys.map((pk) => ({
        id: pk.id,
        transports: parseTransports(pk.transports),
      })),
    });

    const challengeId = storeChallenge('login', options.challenge, primaryUser.id);
    res.json({ challengeId, options });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login/verify', async (req, res, next) => {
  try {
    const schema = z.object({
      challengeId: z.string().min(1),
      response: z.any(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid login payload.' });
      return;
    }

    const stored = consumeChallenge(parsed.data.challengeId, 'login');
    if (!stored) {
      res.status(400).json({ error: 'Login challenge expired. Please try again.' });
      return;
    }

    const credId = parsed.data.response?.id as string | undefined;
    if (!credId) {
      res.status(400).json({ error: 'Missing credential ID in assertion.' });
      return;
    }

    const passkey = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(credId) as
      | PasskeyRow
      | undefined;
    if (!passkey) {
      res.status(401).json({ error: 'Passkey not recognized.' });
      return;
    }

    const { rpID, origin } = getRpParams(req);
    const verification = await verifyAuthenticationResponse({
      response: parsed.data.response,
      expectedChallenge: stored.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      credential: {
        id: passkey.id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: passkey.counter,
        transports: parseTransports(passkey.transports),
      },
    });

    if (!verification.verified) {
      res.status(401).json({ error: 'Passkey authentication failed.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(
      verification.authenticationInfo.newCounter,
      now,
      passkey.id
    );

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(passkey.user_id) as unknown as UserRow;
    ensureUserSettings(user.id);

    const session = createSession(user.id);
    setSessionCookie(res, session.token, session.expiresAt);

    res.json({
      verified: true,
      user: {
        id: user.id,
        displayName: user.display_name,
        email: user.email,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (req, res) => {
  const token = req.cookies?.dayflow_session;
  if (token && typeof token === 'string') {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/passkeys', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      'SELECT id, name, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC'
    )
    .all(req.user!.id) as Array<{
    id: string;
    name: string;
    device_type: string | null;
    backed_up: number;
    created_at: string;
    last_used_at: string | null;
  }>;

  res.json({
    passkeys: rows.map((r) => ({
      id: r.id,
      name: r.name,
      deviceType: r.device_type,
      backedUp: Boolean(r.backed_up),
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    })),
  });
});

authRouter.delete('/passkeys/:id', requireAuth, (req, res) => {
  const passkeys = db
    .prepare('SELECT id FROM passkeys WHERE user_id = ?')
    .all(req.user!.id) as Array<{ id: string }>;

  if (passkeys.length <= 1) {
    res.status(400).json({ error: 'Cannot delete your only passkey.' });
    return;
  }

  db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(
    String(req.params.id),
    req.user!.id
  );
  res.json({ ok: true });
});
