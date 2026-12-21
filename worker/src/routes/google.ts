import { Hono } from 'hono';
import type { AppVariables, Env } from '../env';
import { randomHex } from '../crypto';
import { cleanupExpiredAuthRows, requireAuth } from '../db';
import {
  getGoogleConnectionStatus,
  getGoogleRedirectUri,
  GOOGLE_SCOPES,
  isGoogleOAuthConfigured,
  saveGoogleTokens,
} from '../google';

export const googleRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

googleRoutes.get('/status', requireAuth, async (c) => {
  const user = c.get('user')!;
  return c.json(await getGoogleConnectionStatus(c.env, user.id, c.req.url));
});

googleRoutes.get('/connect', requireAuth, async (c) => {
  if (!isGoogleOAuthConfigured(c.env)) {
    return c.json(
      {
        error:
          'Google OAuth is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET as Cloudflare Worker secrets.',
      },
      400
    );
  }

  await cleanupExpiredAuthRows(c.env);
  const user = c.get('user')!;
  const state = randomHex(24);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    'INSERT INTO challenges (id, user_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(state, user.id, 'google_oauth', state, expiresAt)
    .run();

  const redirectUri = getGoogleRedirectUri(c.env, c.req.url);
  const params = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    scope: GOOGLE_SCOPES.join(' '),
    state,
  });

  return c.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
});

googleRoutes.get('/callback', async (c) => {
  const origin = new URL(c.req.url).origin;
  const code = c.req.query('code');
  const state = c.req.query('state');
  const errParam = c.req.query('error');

  if (errParam) {
    return c.redirect(`${origin}/settings?google=error&message=${encodeURIComponent(errParam)}`);
  }
  if (!code || !state) {
    return c.redirect(`${origin}/settings?google=error&message=Missing+OAuth+parameters`);
  }

  await cleanupExpiredAuthRows(c.env);
  const entry = await c.env.DB.prepare(
    'SELECT user_id, expires_at FROM challenges WHERE id = ? AND purpose = ?'
  )
    .bind(state, 'google_oauth')
    .first<{ user_id: string | null; expires_at: string }>();

  await c.env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(state).run();

  if (!entry || !entry.user_id || new Date(entry.expires_at).getTime() <= Date.now()) {
    return c.redirect(`${origin}/settings?google=error&message=Invalid+or+expired+state`);
  }

  try {
    const redirectUri = getGoogleRedirectUri(c.env, c.req.url);
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID!,
        client_secret: c.env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => '');
      return c.redirect(
        `${origin}/settings?google=error&message=${encodeURIComponent(errText.slice(0, 150) || 'Token exchange failed')}`
      );
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    let googleEmail: string | null = null;
    try {
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      if (infoRes.ok) {
        const info = (await infoRes.json()) as { email?: string };
        googleEmail = info.email ?? null;
      }
    } catch {
      // non-fatal
    }

    await saveGoogleTokens(
      c.env,
      entry.user_id,
      {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token ?? null,
        expiry_date: Date.now() + (tokens.expires_in ?? 3600) * 1000,
        scope: tokens.scope ?? null,
      },
      googleEmail
    );

    if (googleEmail) {
      await c.env.DB.prepare('UPDATE users SET email = COALESCE(email, ?) WHERE id = ?')
        .bind(googleEmail, entry.user_id)
        .run();
    }

    return c.redirect(`${origin}/settings?google=connected`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OAuth exchange failed';
    return c.redirect(`${origin}/settings?google=error&message=${encodeURIComponent(msg)}`);
  }
});

googleRoutes.post('/disconnect', requireAuth, async (c) => {
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM google_tokens WHERE user_id = ?').bind(user.id).run();
  return c.json({ ok: true });
});
