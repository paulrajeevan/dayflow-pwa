import { google } from 'googleapis';
import { config } from '../config.js';
import { decrypt, encrypt } from '../auth/crypto.js';
import { db } from '../db/database.js';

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

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

export function createOAuth2Client() {
  return new google.auth.OAuth2(
    config.googleClientId,
    config.googleClientSecret,
    config.googleRedirectUri
  );
}

export function getGoogleConnectionStatus(userId: string): {
  oauthConfigured: boolean;
  connected: boolean;
  email: string | null;
  updatedAt: string | null;
  redirectUri: string;
} {
  const row = db
    .prepare('SELECT google_email, refresh_token_enc, access_token_enc, updated_at FROM google_tokens WHERE user_id = ?')
    .get(userId) as
    | { google_email: string | null; refresh_token_enc: string | null; access_token_enc: string | null; updated_at: string }
    | undefined;

  return {
    oauthConfigured: isGoogleOAuthConfigured(),
    connected: Boolean(row && (row.refresh_token_enc || row.access_token_enc)),
    email: row?.google_email ?? null,
    updatedAt: row?.updated_at ?? null,
    redirectUri: config.googleRedirectUri,
  };
}

export function saveGoogleTokens(
  userId: string,
  tokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
    scope?: string | null;
  },
  googleEmail?: string | null
): void {
  const existing = db
    .prepare('SELECT * FROM google_tokens WHERE user_id = ?')
    .get(userId) as GoogleTokenRow | undefined;

  const accessEnc = tokens.access_token
    ? encrypt(tokens.access_token)
    : existing?.access_token_enc ?? null;
  const refreshEnc = tokens.refresh_token
    ? encrypt(tokens.refresh_token)
    : existing?.refresh_token_enc ?? null;
  const expiry = tokens.expiry_date ?? existing?.expiry_date ?? null;
  const scope = tokens.scope ?? existing?.scope ?? null;
  const email = googleEmail !== undefined ? googleEmail : existing?.google_email ?? null;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO google_tokens (user_id, google_email, access_token_enc, refresh_token_enc, expiry_date, scope, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       google_email = excluded.google_email,
       access_token_enc = excluded.access_token_enc,
       refresh_token_enc = excluded.refresh_token_enc,
       expiry_date = excluded.expiry_date,
       scope = excluded.scope,
       updated_at = excluded.updated_at`
  ).run(userId, email, accessEnc, refreshEnc, expiry, scope, now);
}

export function getAuthedGoogleClient(userId: string) {
  if (!isGoogleOAuthConfigured()) {
    throw new Error('Google OAuth is not configured on the server (.env GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).');
  }

  const row = db
    .prepare('SELECT * FROM google_tokens WHERE user_id = ?')
    .get(userId) as GoogleTokenRow | undefined;

  if (!row || (!row.refresh_token_enc && !row.access_token_enc)) {
    throw new Error('Google account is not connected. Connect your Google account in Settings.');
  }

  const oauth2Client = createOAuth2Client();
  oauth2Client.setCredentials({
    access_token: row.access_token_enc ? decrypt(row.access_token_enc) : undefined,
    refresh_token: row.refresh_token_enc ? decrypt(row.refresh_token_enc) : undefined,
    expiry_date: row.expiry_date ?? undefined,
    scope: row.scope ?? undefined,
  });

  oauth2Client.on('tokens', (newTokens) => {
    try {
      saveGoogleTokens(userId, newTokens);
    } catch (err) {
      console.error('Failed to persist refreshed Google tokens:', err);
    }
  });

  return oauth2Client;
}
