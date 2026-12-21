import { decrypt, encrypt } from './crypto';
import type { Env } from './env';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/userinfo.email',
];

export interface GoogleTokenRow {
  user_id: string;
  google_email: string | null;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  expiry_date: number | null;
  scope: string | null;
  updated_at: string;
}

export function isGoogleOAuthConfigured(env: Env): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function getGoogleRedirectUri(env: Env, requestUrl: string): string {
  if (env.GOOGLE_REDIRECT_URI?.trim()) return env.GOOGLE_REDIRECT_URI.trim();
  return `${new URL(requestUrl).origin}/api/google/callback`;
}

export async function getGoogleConnectionStatus(env: Env, userId: string, requestUrl: string) {
  const row = await env.DB.prepare(
    'SELECT google_email, refresh_token_enc, access_token_enc, updated_at FROM google_tokens WHERE user_id = ?'
  )
    .bind(userId)
    .first<{
      google_email: string | null;
      refresh_token_enc: string | null;
      access_token_enc: string | null;
      updated_at: string;
    }>();

  return {
    oauthConfigured: isGoogleOAuthConfigured(env),
    connected: Boolean(row && (row.refresh_token_enc || row.access_token_enc)),
    email: row?.google_email ?? null,
    updatedAt: row?.updated_at ?? null,
    redirectUri: getGoogleRedirectUri(env, requestUrl),
  };
}

export async function saveGoogleTokens(
  env: Env,
  userId: string,
  tokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
    scope?: string | null;
  },
  googleEmail?: string | null
): Promise<void> {
  const existing = await env.DB.prepare('SELECT * FROM google_tokens WHERE user_id = ?')
    .bind(userId)
    .first<GoogleTokenRow>();

  const accessEnc = tokens.access_token
    ? await encrypt(env, tokens.access_token)
    : existing?.access_token_enc ?? null;
  const refreshEnc = tokens.refresh_token
    ? await encrypt(env, tokens.refresh_token)
    : existing?.refresh_token_enc ?? null;
  const expiry = tokens.expiry_date ?? existing?.expiry_date ?? null;
  const scope = tokens.scope ?? existing?.scope ?? null;
  const email = googleEmail !== undefined ? googleEmail : existing?.google_email ?? null;
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO google_tokens (user_id, google_email, access_token_enc, refresh_token_enc, expiry_date, scope, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       google_email = excluded.google_email,
       access_token_enc = excluded.access_token_enc,
       refresh_token_enc = excluded.refresh_token_enc,
       expiry_date = excluded.expiry_date,
       scope = excluded.scope,
       updated_at = excluded.updated_at`
  )
    .bind(userId, email, accessEnc, refreshEnc, expiry, scope, now)
    .run();
}

export async function getGoogleAccessToken(env: Env, userId: string): Promise<string> {
  if (!isGoogleOAuthConfigured(env)) {
    throw new Error(
      'Google OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET Worker secrets.'
    );
  }

  const row = await env.DB.prepare('SELECT * FROM google_tokens WHERE user_id = ?')
    .bind(userId)
    .first<GoogleTokenRow>();

  if (!row || (!row.refresh_token_enc && !row.access_token_enc)) {
    throw new Error('Google account is not connected. Connect your Google account in Settings.');
  }

  const isFresh = row.access_token_enc && row.expiry_date && row.expiry_date > Date.now() + 60_000;
  if (isFresh && row.access_token_enc) {
    return decrypt(env, row.access_token_enc);
  }

  if (!row.refresh_token_enc) {
    if (row.access_token_enc) return decrypt(env, row.access_token_enc);
    throw new Error('Google refresh token missing. Please reconnect Google in Settings.');
  }

  const refreshToken = await decrypt(env, row.refresh_token_enc);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to refresh Google access token (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    expires_in?: number;
    scope?: string;
    refresh_token?: string;
  };

  await saveGoogleTokens(env, userId, {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? null,
    expiry_date: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope ?? row.scope,
  });

  return data.access_token;
}

export async function googleApiFetch<T = unknown>(
  env: Env,
  userId: string,
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await getGoogleAccessToken(env, userId);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google API error (${res.status}): ${errText.slice(0, 300)}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
