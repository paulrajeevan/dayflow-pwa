import { Router } from 'express';
import { google } from 'googleapis';
import { z } from 'zod';
import {
  BUDGET_CATEGORIES,
  INCOME_SOURCES,
  PAYMENT_METHODS,
} from '../config.js';
import { requireAuth } from '../auth/middleware.js';
import { db, ensureUserSettings } from '../db/database.js';
import { getAuthedGoogleClient, getGoogleConnectionStatus } from '../google/client.js';
import { parseBudgetInput } from '../ai/gemini.js';

export const budgetRouter = Router();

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

function parseNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  const str = String(raw ?? '')
    .replace(/LKR|Rs\.?|,|\s/gi, '')
    .trim();
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

function columnIndexToLetter(idx: number): string {
  let letter = '';
  let n = idx;
  while (n >= 0) {
    letter = String.fromCharCode((n % 26) + 65) + letter;
    n = Math.floor(n / 26) - 1;
  }
  return letter;
}

function computeTotals(
  categories: CategorySummary[],
  expenses: ExpenseEntry[],
  incomes: IncomeEntry[]
) {
  const totalIncome = incomes.reduce((sum, i) => sum + i.amount, 0);
  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);
  const totalPlanned = categories.reduce((sum, c) => sum + c.planned, 0);
  return {
    totalIncome,
    totalExpenses,
    netBalance: totalIncome - totalExpenses,
    totalPlanned,
    remainingBudget: totalPlanned - totalExpenses,
  };
}

function readCachedBudget(userId: string, sheetId: string, googleConnected: boolean, syncError?: string): BudgetSnapshot {
  const row = db
    .prepare('SELECT payload_json, updated_at FROM local_budget_cache WHERE user_id = ?')
    .get(userId) as { payload_json: string; updated_at: string } | undefined;

  if (row) {
    const parsed = JSON.parse(row.payload_json) as BudgetSnapshot;
    return {
      ...parsed,
      sheetId,
      googleConnected,
      source: 'cache',
      lastSyncedAt: row.updated_at,
      syncError: syncError || null,
    };
  }

  const emptyCats: CategorySummary[] = BUDGET_CATEGORIES.map((category) => ({
    category,
    planned: 0,
    actual: 0,
    remaining: 0,
  }));

  return {
    sheetId,
    currency: 'LKR',
    source: 'empty',
    googleConnected,
    lastSyncedAt: new Date().toISOString(),
    syncError: syncError || null,
    categories: emptyCats,
    expenses: [],
    incomes: [],
    totals: computeTotals(emptyCats, [], []),
  };
}

function writeCachedBudget(userId: string, snapshot: BudgetSnapshot, syncedFromGoogle: boolean) {
  db.prepare(
    `INSERT INTO local_budget_cache (user_id, payload_json, synced_from_google, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       payload_json = excluded.payload_json,
       synced_from_google = excluded.synced_from_google,
       updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(snapshot), syncedFromGoogle ? 1 : 0, snapshot.lastSyncedAt);
}

async function fetchBudgetFromGoogle(userId: string, sheetId: string): Promise<BudgetSnapshot> {
  const auth = getAuthedGoogleClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });

  const [summaryRes, expenseRes, incomeRes] = await Promise.all([
    sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: `'Summary & Budget'!A1:J60`,
      valueRenderOption: 'FORMATTED_VALUE',
    }),
    sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: `'Expense Log'!A1:E1000`,
      valueRenderOption: 'FORMATTED_VALUE',
    }),
    sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: `'Income Log'!A1:D1000`,
      valueRenderOption: 'FORMATTED_VALUE',
    }),
  ]);

  const expenseRows = expenseRes.data.values || [];
  const expenses: ExpenseEntry[] = [];
  for (let i = 1; i < expenseRows.length; i++) {
    const r = expenseRows[i];
    if (!r || (!r[0] && !r[1] && !r[2] && !r[4])) continue;
    const dateVal = String(r[0] || '').trim();
    const catVal = String(r[1] || '').trim();
    const descVal = String(r[2] || '').trim();
    const payVal = String(r[3] || '').trim();
    const amtVal = parseNumber(r[4]);
    if (!dateVal && !descVal && amtVal === 0) continue;
    expenses.push({
      rowNumber: i + 1,
      date: dateVal,
      category: catVal || 'Miscellaneous',
      description: descVal,
      paymentMethod: payVal || 'Cash',
      amount: amtVal,
    });
  }

  const incomeRows = incomeRes.data.values || [];
  const incomes: IncomeEntry[] = [];
  for (let i = 1; i < incomeRows.length; i++) {
    const r = incomeRows[i];
    if (!r || (!r[0] && !r[1] && !r[2] && !r[3])) continue;
    const dateVal = String(r[0] || '').trim();
    const srcVal = String(r[1] || '').trim();
    const notesVal = String(r[2] || '').trim();
    const amtVal = parseNumber(r[3]);
    if (!dateVal && !notesVal && amtVal === 0) continue;
    incomes.push({
      rowNumber: i + 1,
      date: dateVal,
      source: srcVal || 'Other',
      notes: notesVal,
      amount: amtVal,
    });
  }

  expenses.sort((a, b) => b.rowNumber - a.rowNumber);
  incomes.sort((a, b) => b.rowNumber - a.rowNumber);

  // Parse Summary & Budget planned amounts by matching exact category names
  const summaryRows = summaryRes.data.values || [];
  let plannedColIdx = 1; // default col B
  for (const row of summaryRows) {
    const idx = row.findIndex((cell) => /planned|budget/i.test(String(cell || '')) && !/remaining|summary/i.test(String(cell || '')));
    if (idx > 0) {
      plannedColIdx = idx;
      break;
    }
  }

  const actualByCategory = new Map<string, number>();
  for (const e of expenses) {
    actualByCategory.set(e.category, (actualByCategory.get(e.category) || 0) + e.amount);
  }

  const categories: CategorySummary[] = BUDGET_CATEGORIES.map((category) => {
    let planned = 0;
    let sheetRow: number | undefined;
    for (let rIdx = 0; rIdx < summaryRows.length; rIdx++) {
      const row = summaryRows[rIdx];
      const catCol = row.findIndex((cell) => String(cell || '').trim().toLowerCase() === category.toLowerCase());
      if (catCol !== -1) {
        sheetRow = rIdx + 1;
        const candidateIdx = plannedColIdx > catCol ? plannedColIdx : catCol + 1;
        planned = parseNumber(row[candidateIdx]);
        break;
      }
    }
    const actual = actualByCategory.get(category) || 0;
    return {
      category,
      planned,
      actual,
      remaining: planned - actual,
      sheetRow,
      plannedColIndex: plannedColIdx,
    };
  });

  const snapshot: BudgetSnapshot = {
    sheetId,
    currency: 'LKR',
    source: 'google',
    googleConnected: true,
    lastSyncedAt: new Date().toISOString(),
    syncError: null,
    categories,
    expenses,
    incomes,
    totals: computeTotals(categories, expenses, incomes),
  };

  writeCachedBudget(userId, snapshot, true);
  return snapshot;
}

budgetRouter.get('/', requireAuth, async (req, res) => {
  const settings = ensureUserSettings(req.user!.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = getGoogleConnectionStatus(req.user!.id);

  if (googleStatus.connected && googleStatus.oauthConfigured && sheetId) {
    try {
      const live = await fetchBudgetFromGoogle(req.user!.id, sheetId);
      res.json(live);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync with Google Sheets';
      res.json(readCachedBudget(req.user!.id, sheetId, true, msg));
      return;
    }
  }

  res.json(readCachedBudget(req.user!.id, sheetId, googleStatus.connected));
});

budgetRouter.post('/parse', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({ text: z.string().trim().min(2) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter an expense or income description to parse.' });
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const entry = await parseBudgetInput(req.user!.id, parsed.data.text, today);
    res.json({ entry });
  } catch (err) {
    next(err);
  }
});

const expenseSchema = z.object({
  date: z.string().min(4),
  category: z.enum(BUDGET_CATEGORIES),
  description: z.string().trim().min(1).max(300),
  paymentMethod: z.enum(PAYMENT_METHODS),
  amount: z.number().positive(),
});

budgetRouter.post('/expenses', requireAuth, async (req, res, next) => {
  try {
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid expense entry.', details: parsed.error.flatten() });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      const auth = getAuthedGoogleClient(req.user!.id);
      const sheets = google.sheets({ version: 'v4', auth });
      await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range: `'Expense Log'!A:E`,
        valueInputOption: 'USER_ENTERED',
        insertDataOption: 'INSERT_ROWS',
        requestBody: {
          values: [
            [
              parsed.data.date,
              parsed.data.category,
              parsed.data.description,
              parsed.data.paymentMethod,
              parsed.data.amount,
            ],
          ],
        },
      });
      const updated = await fetchBudgetFromGoogle(req.user!.id, sheetId);
      res.status(201).json(updated);
      return;
    }

    // Local cache fallback when Google is not connected
    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const nextRow = cached.expenses.reduce((m, e) => Math.max(m, e.rowNumber), 1) + 1;
    const expenses = [...cached.expenses, { rowNumber: nextRow, ...parsed.data }].sort(
      (a, b) => b.rowNumber - a.rowNumber
    );
    const categories = cached.categories.map((c) => {
      const actual = expenses.filter((e) => e.category === c.category).reduce((s, e) => s + e.amount, 0);
      return { ...c, actual, remaining: c.planned - actual };
    });
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      categories,
      expenses,
      totals: computeTotals(categories, expenses, cached.incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.status(201).json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

budgetRouter.put('/expenses/:rowNumber', requireAuth, async (req, res, next) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    if (!Number.isInteger(rowNumber) || rowNumber < 2) {
      res.status(400).json({ error: 'Invalid row number.' });
      return;
    }
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid expense entry.' });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      const auth = getAuthedGoogleClient(req.user!.id);
      const sheets = google.sheets({ version: 'v4', auth });
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: `'Expense Log'!A${rowNumber}:E${rowNumber}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [
            [
              parsed.data.date,
              parsed.data.category,
              parsed.data.description,
              parsed.data.paymentMethod,
              parsed.data.amount,
            ],
          ],
        },
      });
      res.json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const expenses = cached.expenses
      .map((e) => (e.rowNumber === rowNumber ? { rowNumber, ...parsed.data } : e))
      .sort((a, b) => b.rowNumber - a.rowNumber);
    const categories = cached.categories.map((c) => {
      const actual = expenses.filter((e) => e.category === c.category).reduce((s, e) => s + e.amount, 0);
      return { ...c, actual, remaining: c.planned - actual };
    });
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      categories,
      expenses,
      totals: computeTotals(categories, expenses, cached.incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

async function deleteSheetRow(userId: string, sheetId: string, tabName: string, rowNumber: number) {
  const auth = getAuthedGoogleClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: sheetId,
    fields: 'sheets.properties(sheetId,title)',
  });
  const sheetTab = meta.data.sheets?.find((s) => s.properties?.title === tabName);
  const gid = sheetTab?.properties?.sheetId;
  if (gid === undefined || gid === null) {
    throw new Error(`Could not find tab "${tabName}" in spreadsheet.`);
  }
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: sheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId: gid,
              dimension: 'ROWS',
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    },
  });
}

budgetRouter.delete('/expenses/:rowNumber', requireAuth, async (req, res, next) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    if (!Number.isInteger(rowNumber) || rowNumber < 2) {
      res.status(400).json({ error: 'Invalid row number.' });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      await deleteSheetRow(req.user!.id, sheetId, 'Expense Log', rowNumber);
      res.json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const expenses = cached.expenses
      .filter((e) => e.rowNumber !== rowNumber)
      .sort((a, b) => b.rowNumber - a.rowNumber);
    const categories = cached.categories.map((c) => {
      const actual = expenses.filter((e) => e.category === c.category).reduce((s, e) => s + e.amount, 0);
      return { ...c, actual, remaining: c.planned - actual };
    });
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      categories,
      expenses,
      totals: computeTotals(categories, expenses, cached.incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

const incomeSchema = z.object({
  date: z.string().min(4),
  source: z.enum(INCOME_SOURCES),
  notes: z.string().trim().max(300).default(''),
  amount: z.number().positive(),
});

budgetRouter.post('/incomes', requireAuth, async (req, res, next) => {
  try {
    const parsed = incomeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid income entry.' });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      const auth = getAuthedGoogleClient(req.user!.id);
      const sheets = google.sheets({ version: 'v4', auth });
      await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range: `'Income Log'!A:D`,
        valueInputOption: 'USER_ENTERED',
        insertDataOption: 'INSERT_ROWS',
        requestBody: {
          values: [[parsed.data.date, parsed.data.source, parsed.data.notes, parsed.data.amount]],
        },
      });
      res.status(201).json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const nextRow = cached.incomes.reduce((m, i) => Math.max(m, i.rowNumber), 1) + 1;
    const incomes = [...cached.incomes, { rowNumber: nextRow, ...parsed.data }].sort(
      (a, b) => b.rowNumber - a.rowNumber
    );
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      incomes,
      totals: computeTotals(cached.categories, cached.expenses, incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.status(201).json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

budgetRouter.put('/incomes/:rowNumber', requireAuth, async (req, res, next) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    if (!Number.isInteger(rowNumber) || rowNumber < 2) {
      res.status(400).json({ error: 'Invalid row number.' });
      return;
    }
    const parsed = incomeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid income entry.' });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      const auth = getAuthedGoogleClient(req.user!.id);
      const sheets = google.sheets({ version: 'v4', auth });
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: `'Income Log'!A${rowNumber}:D${rowNumber}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [[parsed.data.date, parsed.data.source, parsed.data.notes, parsed.data.amount]],
        },
      });
      res.json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const incomes = cached.incomes
      .map((i) => (i.rowNumber === rowNumber ? { rowNumber, ...parsed.data } : i))
      .sort((a, b) => b.rowNumber - a.rowNumber);
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      incomes,
      totals: computeTotals(cached.categories, cached.expenses, incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

budgetRouter.delete('/incomes/:rowNumber', requireAuth, async (req, res, next) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    if (!Number.isInteger(rowNumber) || rowNumber < 2) {
      res.status(400).json({ error: 'Invalid row number.' });
      return;
    }
    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      await deleteSheetRow(req.user!.id, sheetId, 'Income Log', rowNumber);
      res.json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const incomes = cached.incomes
      .filter((i) => i.rowNumber !== rowNumber)
      .sort((a, b) => b.rowNumber - a.rowNumber);
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      incomes,
      totals: computeTotals(cached.categories, cached.expenses, incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});

// Formula-safe Planned Budget updater for Summary & Budget tab
budgetRouter.put('/planned', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      category: z.enum(BUDGET_CATEGORIES),
      planned: z.number().min(0),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid planned budget payload.' });
      return;
    }

    const settings = ensureUserSettings(req.user!.id);
    const sheetId = settings.budget_sheet_id;
    const googleStatus = getGoogleConnectionStatus(req.user!.id);

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      const auth = getAuthedGoogleClient(req.user!.id);
      const sheets = google.sheets({ version: 'v4', auth });

      // ALWAYS read FORMULA first so we NEVER overwrite SUMIFS, SUM, or SPARKLINE formulas!
      const formulaRes = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range: `'Summary & Budget'!A1:J60`,
        valueRenderOption: 'FORMULA',
      });
      const rows = formulaRes.data.values || [];

      let plannedColIdx = 1;
      for (const row of rows) {
        const idx = row.findIndex(
          (cell) =>
            /planned|budget/i.test(String(cell || '')) &&
            !/remaining|summary/i.test(String(cell || ''))
        );
        if (idx > 0) {
          plannedColIdx = idx;
          break;
        }
      }

      let targetRowIdx = -1;
      let targetColIdx = plannedColIdx;
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const catCol = rows[rIdx].findIndex(
          (cell) => String(cell || '').trim().toLowerCase() === parsed.data.category.toLowerCase()
        );
        if (catCol !== -1) {
          targetRowIdx = rIdx;
          targetColIdx = plannedColIdx > catCol ? plannedColIdx : catCol + 1;
          break;
        }
      }

      if (targetRowIdx === -1) {
        res.status(404).json({
          error: `Could not locate category "${parsed.data.category}" on the Summary & Budget tab.`,
        });
        return;
      }

      const existingVal = String(rows[targetRowIdx][targetColIdx] ?? '').trim();
      if (existingVal.startsWith('=')) {
        res.status(409).json({
          error: `Safety block: cell ${columnIndexToLetter(targetColIdx)}${targetRowIdx + 1} contains a formula (${existingVal}) and will not be overwritten.`,
        });
        return;
      }

      const cellA1 = `'Summary & Budget'!${columnIndexToLetter(targetColIdx)}${targetRowIdx + 1}`;
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: cellA1,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [[parsed.data.planned]],
        },
      });

      res.json(await fetchBudgetFromGoogle(req.user!.id, sheetId));
      return;
    }

    const cached = readCachedBudget(req.user!.id, sheetId, false);
    const categories = cached.categories.map((c) =>
      c.category === parsed.data.category
        ? { ...c, planned: parsed.data.planned, remaining: parsed.data.planned - c.actual }
        : c
    );
    const nextSnapshot: BudgetSnapshot = {
      ...cached,
      source: 'cache',
      lastSyncedAt: new Date().toISOString(),
      categories,
      totals: computeTotals(categories, cached.expenses, cached.incomes),
    };
    writeCachedBudget(req.user!.id, nextSnapshot, false);
    res.json(nextSnapshot);
  } catch (err) {
    next(err);
  }
});
