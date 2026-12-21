import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';
import {
  DEFAULT_NORMALIZATIONS,
  DEFAULT_PROFILE_CONTEXT,
  type AppVariables,
  type Env,
  type UserRow,
} from './env';
import { randomHex } from './crypto';

export const SESSION_COOKIE_NAME = 'dayflow_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface SettingsRow {
  user_id: string;
  journal_folder_id: string;
  budget_sheet_id: string;
  currency: string;
  profile_context: string;
  normalizations_json: string;
  gemini_model: string;
  gemini_api_key_enc: string | null;
  updated_at: string;
}

export async function ensureUserSettings(env: Env, userId: string): Promise<SettingsRow> {
  const existing = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?')
    .bind(userId)
    .first<SettingsRow>();
  if (existing) return existing;

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO settings (
      user_id, journal_folder_id, budget_sheet_id, currency,
      profile_context, normalizations_json, gemini_model, gemini_api_key_enc, updated_at
    ) VALUES (?, ?, ?, 'LKR', ?, ?, ?, NULL, ?)`
  )
    .bind(
      userId,
      env.DEFAULT_JOURNAL_FOLDER_ID || '1I8e9Xtlv6KBp5b19hhSgzqZCZNQlNjv0',
      env.DEFAULT_BUDGET_SHEET_ID || '1cCv6HQvKx1ouTVA61VUCWixYDHrE-4l-1LgwjAMOcoY',
      DEFAULT_PROFILE_CONTEXT,
      JSON.stringify(DEFAULT_NORMALIZATIONS),
      env.DEFAULT_GEMINI_MODEL || 'gemini-2.5-flash',
      now
    )
    .run();

  const created = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?')
    .bind(userId)
    .first<SettingsRow>();
  return created!;
}

export function getNormalizations(settings: SettingsRow): Array<{ from: string; to: string }> {
  try {
    const parsed = JSON.parse(settings.normalizations_json);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is { from: string; to: string } =>
          Boolean(item && typeof item.from === 'string' && typeof item.to === 'string')
      );
    }
  } catch {
    // ignore malformed json
  }
  return DEFAULT_NORMALIZATIONS;
}

export function applyNormalizations(
  text: string,
  rules: Array<{ from: string; to: string }>
): string {
  let result = text;
  for (const rule of rules) {
    if (!rule.from.trim()) continue;
    const escaped = rule.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'gi');
    result = result.replace(regex, rule.to);
  }
  return result;
}

export async function cleanupExpiredAuthRows(env: Env): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
}

export async function createSession(
  env: Env,
  userId: string
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomHex(32);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  )
    .bind(token, userId, now.toISOString(), expiresAt.toISOString())
    .run();
  return { token, expiresAt };
}

export function setSessionCookie(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  token: string,
  expiresAt: Date
): void {
  const isHttps = new URL(c.req.url).protocol === 'https:';
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    expires: expiresAt,
    path: '/',
  });
}

export function clearSessionCookie(
  c: Context<{ Bindings: Env; Variables: AppVariables }>
): void {
  const isHttps = new URL(c.req.url).protocol === 'https:';
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
  });
}

export async function getAuthenticatedUser(
  c: Context<{ Bindings: Env; Variables: AppVariables }>
): Promise<UserRow | null> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) return null;

  const row = await c.env.DB.prepare(
    `SELECT u.id, u.display_name, u.email, u.created_at, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`
  )
    .bind(token)
    .first<UserRow & { expires_at: string }>();

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }

  return {
    id: row.id,
    display_name: row.display_name,
    email: row.email,
    created_at: row.created_at,
  };
}

export const requireAuth: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
  c,
  next
) => {
  const user = await getAuthenticatedUser(c);
  if (!user) {
    return c.json({ error: 'Authentication required. Please unlock with your Passkey.' }, 401);
  }
  c.set('user', user);
  c.set('sessionToken', getCookie(c, SESSION_COOKIE_NAME));
  await next();
};
