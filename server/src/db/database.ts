import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  config,
  DEFAULT_NORMALIZATIONS,
  DEFAULT_PROFILE_CONTEXT,
} from '../config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
const dbPath = path.join(config.dataDir, 'dayflow.sqlite');

export const db = new DatabaseSync(dbPath);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    email TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    device_type TEXT,
    backed_up INTEGER NOT NULL DEFAULT 0,
    transports TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS challenges (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    purpose TEXT NOT NULL,
    challenge TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS google_tokens (
    user_id TEXT PRIMARY KEY,
    google_email TEXT,
    access_token_enc TEXT,
    refresh_token_enc TEXT,
    expiry_date INTEGER,
    scope TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS settings (
    user_id TEXT PRIMARY KEY,
    journal_folder_id TEXT NOT NULL,
    budget_sheet_id TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'LKR',
    profile_context TEXT NOT NULL,
    normalizations_json TEXT NOT NULL,
    gemini_model TEXT NOT NULL,
    gemini_api_key_enc TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'default',
    tags_json TEXT NOT NULL DEFAULT '[]',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    note_date TEXT,
    drive_doc_id TEXT,
    source TEXT NOT NULL DEFAULT 'pwa',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS daily_reviews (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    review_date TEXT NOT NULL,
    source_logs TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    positives_json TEXT NOT NULL,
    negatives_json TEXT NOT NULL,
    improvements_json TEXT NOT NULL,
    checklist_json TEXT NOT NULL,
    drive_doc_id TEXT,
    drive_doc_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS rapid_teach_lessons (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    topic TEXT NOT NULL,
    hint TEXT,
    duration_minutes INTEGER NOT NULL DEFAULT 2,
    concept TEXT NOT NULL,
    why_it_matters TEXT NOT NULL,
    quick_example TEXT NOT NULL,
    one_line_check TEXT NOT NULL,
    is_bookmarked INTEGER NOT NULL DEFAULT 0,
    is_mastered INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS local_budget_cache (
    user_id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    synced_from_google INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

export interface UserRow {
  id: string;
  display_name: string;
  email: string | null;
  created_at: string;
}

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

export function ensureUserSettings(userId: string): SettingsRow {
  const existing = db
    .prepare('SELECT * FROM settings WHERE user_id = ?')
    .get(userId) as SettingsRow | undefined;
  if (existing) return existing;

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (
      user_id, journal_folder_id, budget_sheet_id, currency,
      profile_context, normalizations_json, gemini_model, gemini_api_key_enc, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    userId,
    config.defaultJournalFolderId,
    config.defaultBudgetSheetId,
    'LKR',
    DEFAULT_PROFILE_CONTEXT,
    JSON.stringify(DEFAULT_NORMALIZATIONS),
    config.defaultGeminiModel,
    now
  );

  return db
    .prepare('SELECT * FROM settings WHERE user_id = ?')
    .get(userId) as unknown as SettingsRow;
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

export function cleanupExpiredAuthRows(): void {
  const now = new Date().toISOString();
  db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(now);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
}
