export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  RP_NAME: string;
  RP_ID?: string;
  RP_ORIGIN?: string;
  ENCRYPTION_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GEMINI_API_KEY?: string;
  DEFAULT_JOURNAL_FOLDER_ID?: string;
  DEFAULT_BUDGET_SHEET_ID?: string;
  DEFAULT_GEMINI_MODEL: string;
}

export interface UserRow {
  id: string;
  display_name: string;
  email: string | null;
  created_at: string;
}

export interface AppVariables {
  user?: UserRow;
  sessionToken?: string;
}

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
