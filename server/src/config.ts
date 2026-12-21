import path from 'node:path';
import dotenv from 'dotenv';

// Load root .env if present (works when run from root or server/)
dotenv.config({ path: path.resolve(process.cwd(), '..', '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  clientUrl: (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, ''),
  rpId: (process.env.RP_ID || '').trim(),
  rpOrigin: (process.env.RP_ORIGIN || '').trim(),
  rpName: process.env.RP_NAME || 'DayFlow Hub',
  encryptionSecret: (process.env.ENCRYPTION_SECRET || '').trim(),
  googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
  googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
  googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI || 'http://localhost:4000/api/google/callback').trim(),
  defaultJournalFolderId: (process.env.DEFAULT_JOURNAL_FOLDER_ID || '1I8e9Xtlv6KBp5b19hhSgzqZCZNQlNjv0').trim(),
  defaultBudgetSheetId: (process.env.DEFAULT_BUDGET_SHEET_ID || '1cCv6HQvKx1ouTVA61VUCWixYDHrE-4l-1LgwjAMOcoY').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  defaultGeminiModel: (process.env.DEFAULT_GEMINI_MODEL || 'gemini-2.5-flash').trim(),
  dataDir: path.resolve(import.meta.dirname, '..', 'data'),
  clientDistDir: path.resolve(import.meta.dirname, '..', '..', 'client', 'dist'),
};

export const BUDGET_CATEGORIES = [
  'Food & Dining',
  'Hostel & Utilities',
  'Transport',
  'University & Study',
  'Mobile & Internet',
  'Personal & Fitness',
  'Savings',
  'Miscellaneous',
] as const;

export const PAYMENT_METHODS = [
  'Cash',
  'Card',
  'Bank Transfer / LankaQR',
] as const;

export const INCOME_SOURCES = [
  'Allowance',
  'Freelance/Project',
  'Tutoring',
  'Other',
] as const;

export const DEFAULT_PROFILE_CONTEXT =
  'University coursework, software projects, calisthenics, English/Sinhala practice, STEAM Club volunteering.';

export const DEFAULT_NORMALIZATIONS = [
  { from: 'STEM club', to: 'STEAM club' },
];
