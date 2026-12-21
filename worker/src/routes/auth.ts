import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { z } from 'zod';
import type { AppVariables, Env, UserRow } from '../env';
import { fromBase64, toBase64 } from '../crypto';
import {
  cleanupExpiredAuthRows,
  clearSessionCookie,
  createSession,
  ensureUserSettings,
  getAuthenticatedUser,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../db';

export const authRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface PasskeyRow {
  id: string;
  user_id: string;
  name: string;
  public_key: string;
  counter: number;
  device_type: string | null;
  backed_up: number;
  transports: string | null;
  created_at: string;
  last_used_at: string | null;
}

function getRpParams(env: Env, requestUrl: string, originHeader?: string): { rpID: string; origin: string } {
  const reqOrigin = new URL(requestUrl).origin;
  let origin = env.RP_ORIGIN?.trim() || originHeader || reqOrigin;
  let rpID = env.RP_ID?.trim() || '';

  if (!rpID) {
    try {
      rpID = new URL(origin).hostname;
    } catch {
      rpID = new URL(requestUrl).hostname;
      origin = reqOrigin;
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

async function getPrimaryUser(env: Env): Promise<UserRow | null> {
  return env.DB.prepare('SELECT * FROM users ORDER BY created_at ASC LIMIT 1').first<UserRow>();
}

async function storeChallenge(
  env: Env,
  purpose: 'register' | 'login',
  challenge: string,
  userId?: string
): Promise<string> {
  await cleanupExpiredAuthRows(env);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  await env.DB.prepare(
    'INSERT INTO challenges (id, user_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, userId ?? null, purpose, challenge, expiresAt)
    .run();
  return id;
}

async function consumeChallenge(env: Env, id: string, purpose: 'register' | 'login') {
  const row = await env.DB.prepare('SELECT * FROM challenges WHERE id = ? AND purpose = ?')
    .bind(id, purpose)
    .first<{ id: string; user_id: string | null; challenge: string; expires_at: string }>();
  if (!row) return null;
  await env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(id).run();
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

authRoutes.get('/status', async (c) => {
  await cleanupExpiredAuthRows(c.env);
  const [primaryUser, authUser, countRow] = await Promise.all([
    getPrimaryUser(c.env),
    getAuthenticatedUser(c),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM passkeys').first<{ count: number }>(),
  ]);
  const passkeyCount = Number(countRow?.count || 0);

  return c.json({
    initialized: Boolean(primaryUser && passkeyCount > 0),
    authenticated: Boolean(authUser),
    passkeyCount,
    user: authUser
      ? { id: authUser.id, displayName: authUser.display_name, email: authUser.email }
      : null,
  });
});

authRoutes.post('/register/options', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const schema = z.object({
    displayName: z.string().trim().min(1).max(60).optional(),
    passkeyName: z.string().trim().min(1).max(60).optional(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid registration input.' }, 400);
  }

  const [primaryUser, authUser, countRow] = await Promise.all([
    getPrimaryUser(c.env),
    getAuthenticatedUser(c),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM passkeys').first<{ count: number }>(),
  ]);
  const existingPasskeyCount = Number(countRow?.count || 0);

  if (primaryUser && existingPasskeyCount > 0 && !authUser) {
    return c.json(
      { error: 'Passkey already configured. Unlock with your existing passkey to add another device.' },
      403
    );
  }

  const targetUser = authUser
    ? { id: authUser.id, displayName: authUser.display_name, userName: authUser.email || authUser.display_name }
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

  const credsRes = await c.env.DB.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?')
    .bind(targetUser.id)
    .all<{ id: string; transports: string | null }>();

  const { rpID } = getRpParams(c.env, c.req.url, c.req.header('origin'));
  const options = await generateRegistrationOptions({
    rpName: c.env.RP_NAME || 'DayFlow Hub',
    rpID,
    userName: targetUser.userName,
    userDisplayName: targetUser.displayName,
    userID: new Uint8Array(Array.from(new TextEncoder().encode(targetUser.id))),
    attestationType: 'none',
    excludeCredentials: (credsRes.results || []).map((cr) => ({
      id: cr.id,
      transports: parseTransports(cr.transports),
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
  });

  const challengeId = await storeChallenge(c.env, 'register', options.challenge, targetUser.id);
  return c.json({
    challengeId,
    options,
    displayName: targetUser.displayName,
    passkeyName: parsed.data.passkeyName || 'Primary Device',
  });
});

authRoutes.post('/register/verify', async (c) => {
  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    challengeId: z.string().min(1),
    response: z.any(),
    displayName: z.string().trim().min(1).max(60).optional(),
    passkeyName: z.string().trim().min(1).max(60).optional(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid verification payload.' }, 400);
  }

  const stored = await consumeChallenge(c.env, parsed.data.challengeId, 'register');
  if (!stored || !stored.user_id) {
    return c.json({ error: 'Registration challenge expired. Please try again.' }, 400);
  }

  const { rpID, origin } = getRpParams(c.env, c.req.url, c.req.header('origin'));
  const verification = await verifyRegistrationResponse({
    response: parsed.data.response,
    expectedChallenge: stored.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: false,
  });

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: 'Passkey verification failed.' }, 400);
  }

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const now = new Date().toISOString();

  let user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
    .bind(stored.user_id)
    .first<UserRow>();
  if (!user) {
    const displayName = parsed.data.displayName || 'DayFlow Owner';
    await c.env.DB.prepare('INSERT INTO users (id, display_name, email, created_at) VALUES (?, ?, NULL, ?)')
      .bind(stored.user_id, displayName, now)
      .run();
    user = (await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
      .bind(stored.user_id)
      .first<UserRow>())!;
  }

  await ensureUserSettings(c.env, user.id);

  const passkeyName = parsed.data.passkeyName || `Passkey (${new Date().toLocaleDateString()})`;
  await c.env.DB.prepare(
    `INSERT INTO passkeys (id, user_id, name, public_key, counter, device_type, backed_up, transports, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      credential.id,
      user.id,
      passkeyName,
      toBase64(credential.publicKey),
      credential.counter,
      credentialDeviceType,
      credentialBackedUp ? 1 : 0,
      JSON.stringify(credential.transports || []),
      now,
      now
    )
    .run();

  const session = await createSession(c.env, user.id);
  setSessionCookie(c, session.token, session.expiresAt);

  return c.json({
    verified: true,
    user: { id: user.id, displayName: user.display_name, email: user.email },
    passkey: {
      id: credential.id,
      name: passkeyName,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      createdAt: now,
    },
  });
});

authRoutes.post('/login/options', async (c) => {
  const primaryUser = await getPrimaryUser(c.env);
  if (!primaryUser) {
    return c.json({ error: 'No account found. Create your first passkey.' }, 400);
  }

  const pkRes = await c.env.DB.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?')
    .bind(primaryUser.id)
    .all<{ id: string; transports: string | null }>();
  const passkeys = pkRes.results || [];
  if (!passkeys.length) {
    return c.json({ error: 'No passkeys registered. Create your first passkey.' }, 400);
  }

  const { rpID } = getRpParams(c.env, c.req.url, c.req.header('origin'));
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'preferred',
    allowCredentials: passkeys.map((pk) => ({
      id: pk.id,
      transports: parseTransports(pk.transports),
    })),
  });

  const challengeId = await storeChallenge(c.env, 'login', options.challenge, primaryUser.id);
  return c.json({ challengeId, options });
});

authRoutes.post('/login/verify', async (c) => {
  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    challengeId: z.string().min(1),
    response: z.any(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid login payload.' }, 400);
  }

  const stored = await consumeChallenge(c.env, parsed.data.challengeId, 'login');
  if (!stored) {
    return c.json({ error: 'Login challenge expired. Please try again.' }, 400);
  }

  const credId = parsed.data.response?.id as string | undefined;
  if (!credId) {
    return c.json({ error: 'Missing credential ID in assertion.' }, 400);
  }

  const passkey = await c.env.DB.prepare('SELECT * FROM passkeys WHERE id = ?')
    .bind(credId)
    .first<PasskeyRow>();
  if (!passkey) {
    return c.json({ error: 'Passkey not recognized.' }, 401);
  }

  const { rpID, origin } = getRpParams(c.env, c.req.url, c.req.header('origin'));
  const verification = await verifyAuthenticationResponse({
    response: parsed.data.response,
    expectedChallenge: stored.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: false,
    credential: {
      id: passkey.id,
      publicKey: fromBase64(passkey.public_key),
      counter: passkey.counter,
      transports: parseTransports(passkey.transports),
    },
  });

  if (!verification.verified) {
    return c.json({ error: 'Passkey authentication failed.' }, 401);
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, now, passkey.id)
    .run();

  const user = (await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
    .bind(passkey.user_id)
    .first<UserRow>())!;
  await ensureUserSettings(c.env, user.id);

  const session = await createSession(c.env, user.id);
  setSessionCookie(c, session.token, session.expiresAt);

  return c.json({
    verified: true,
    user: { id: user.id, displayName: user.display_name, email: user.email },
  });
});

authRoutes.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.get('/passkeys', requireAuth, async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare(
    'SELECT id, name, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC'
  )
    .bind(user.id)
    .all<{
      id: string;
      name: string;
      device_type: string | null;
      backed_up: number;
      created_at: string;
      last_used_at: string | null;
    }>();

  return c.json({
    passkeys: (res.results || []).map((r) => ({
      id: r.id,
      name: r.name,
      deviceType: r.device_type,
      backedUp: Boolean(r.backed_up),
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    })),
  });
});

authRoutes.delete('/passkeys/:id', requireAuth, async (c) => {
  const user = c.get('user')!;
  const countRow = await c.env.DB.prepare('SELECT COUNT(*) as count FROM passkeys WHERE user_id = ?')
    .bind(user.id)
    .first<{ count: number }>();

  if (Number(countRow?.count || 0) <= 1) {
    return c.json({ error: 'Cannot delete your only passkey.' }, 400);
  }

  await c.env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .run();
  return c.json({ ok: true });
});
