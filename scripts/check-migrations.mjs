import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const EXPECTED_TABLES = [
  'users',
  'passkeys',
  'challenges',
  'sessions',
  'google_tokens',
  'settings',
  'notes',
  'daily_reviews',
  'rapid_teach_lessons',
  'local_budget_cache',
];

const migrationsDir = path.resolve(import.meta.dirname, '..', 'worker', 'migrations');
if (!fs.existsSync(migrationsDir)) {
  console.error(`Migrations directory not found: ${migrationsDir}`);
  process.exit(1);
}

const files = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

if (files.length === 0) {
  console.error('No .sql migration files found.');
  process.exit(1);
}

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON;');

for (const file of files) {
  const fullPath = path.join(migrationsDir, file);
  const sql = fs.readFileSync(fullPath, 'utf8');
  console.log(`Applying migration: ${file}`);
  db.exec(sql);
}

const rows = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;")
  .all();
const actualTables = new Set(rows.map((r) => String(r.name)));

const missing = EXPECTED_TABLES.filter((t) => !actualTables.has(t));
if (missing.length > 0) {
  console.error(`Missing expected tables: ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`Migration check passed (${files.length} file(s), ${EXPECTED_TABLES.length} expected tables verified).`);
