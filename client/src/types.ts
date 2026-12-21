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

export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type IncomeSource = (typeof INCOME_SOURCES)[number];

export interface AuthUser {
  id: string;
  displayName: string;
  email: string | null;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  passkeyCount: number;
  user: AuthUser | null;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface GoogleStatus {
  oauthConfigured: boolean;
  connected: boolean;
  email: string | null;
  updatedAt: string | null;
  redirectUri: string;
}

export interface NormalizationRule {
  from: string;
  to: string;
}

export interface AppSettings {
  journalFolderId: string;
  budgetSheetId: string;
  currency: string;
  profileContext: string;
  normalizations: NormalizationRule[];
  geminiModel: string;
  geminiConfigured: boolean;
  geminiKeySource: 'settings' | 'env' | 'none';
  google: GoogleStatus;
  updatedAt: string;
}

export interface DriveDocSummary {
  id: string;
  name: string;
  createdTime: string | null;
  modifiedTime: string | null;
  webViewLink: string;
}

export interface DriveDocDetail extends DriveDocSummary {
  content: string;
}

export interface DailyReview {
  id: string;
  reviewDate: string;
  sourceLogs: string;
  snapshot: string;
  positives: string[];
  negatives: string[];
  improvements: string[];
  checklist: Array<{ text: string; done: boolean }>;
  driveDocId: string | null;
  driveDocUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocsResponse {
  googleConnected: boolean;
  folderId: string;
  driveDocs: DriveDocSummary[];
  driveError: string | null;
  localReviews: DailyReview[];
}

export interface KeepNote {
  id: string;
  title: string;
  content: string;
  color: string;
  tags: string[];
  isPinned: boolean;
  isArchived: boolean;
  noteDate: string | null;
  driveDocId: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseEntry {
  rowNumber: number;
  date: string;
  category: string;
  description: string;
  paymentMethod: string;
  amount: number;
}

export interface IncomeEntry {
  rowNumber: number;
  date: string;
  source: string;
  notes: string;
  amount: number;
}

export interface CategorySummary {
  category: string;
  planned: number;
  actual: number;
  remaining: number;
  sheetRow?: number;
  plannedColIndex?: number;
}

export interface BudgetSnapshot {
  sheetId: string;
  currency: string;
  source: 'google' | 'cache' | 'empty';
  googleConnected: boolean;
  lastSyncedAt: string;
  syncError?: string | null;
  categories: CategorySummary[];
  expenses: ExpenseEntry[];
  incomes: IncomeEntry[];
  totals: {
    totalIncome: number;
    totalExpenses: number;
    netBalance: number;
    totalPlanned: number;
    remainingBudget: number;
  };
}

export interface RapidTeachLesson {
  id: string;
  topic: string;
  hint: string | null;
  durationMinutes: number;
  concept: string;
  whyItMatters: string;
  quickExample: string;
  oneLineCheck: string;
  isBookmarked: boolean;
  isMastered: boolean;
  createdAt: string;
}

export interface ParsedBudgetEntry {
  actionType: 'expense' | 'income';
  date: string;
  categoryOrSource: string;
  description: string;
  paymentMethod: string;
  amount: number;
}
