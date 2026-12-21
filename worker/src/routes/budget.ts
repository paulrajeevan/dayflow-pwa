import { Hono } from 'hono';
import { z } from 'zod';
import {
  BUDGET_CATEGORIES,
  INCOME_SOURCES,
  PAYMENT_METHODS,
  type AppVariables,
  type Env,
} from '../env';
import { ensureUserSettings, requireAuth } from '../db';
import { getGoogleConnectionStatus, googleApiFetch } from '../google';
import { parseBudgetInput } from '../gemini';

export const budgetRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface ExpenseEntry {
  rowNumber: number;
  date: string;
  category: string;
  description: string;
  paymentMethod: string;
  amount: number;
}

interface IncomeEntry {
  rowNumber: number;
  date: string;
  source: string;
  notes: string;
  amount: number;
}

interface CategorySummary {
  category: string;
  planned: number;
  actual: number;
  remaining: number;
  sheetRow?: number;
  plannedColIndex?: number;
}

interface BudgetSnapshot {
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

function computeTotals(categories: CategorySummary[], expenses: ExpenseEntry[], incomes: IncomeEntry[]) {
  const totalIncome = incomes.reduce((s, i) => s + i.amount, 0);
  const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0);
  const totalPlanned = categories.reduce((s, c) => s + c.planned, 0);
  return {
    totalIncome,
    totalExpenses,
    netBalance: totalIncome - totalExpenses,
    totalPlanned,
    remainingBudget: totalPlanned - totalExpenses,
  };
}

async function readCachedBudget(
  env: Env,
  userId: string,
  sheetId: string,
  googleConnected: boolean,
  syncError?: string
): Promise<BudgetSnapshot> {
  const row = await env.DB.prepare(
    'SELECT payload_json, updated_at FROM local_budget_cache WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ payload_json: string; updated_at: string }>();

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

async function writeCachedBudget(
  env: Env,
  userId: string,
  snapshot: BudgetSnapshot,
  syncedFromGoogle: boolean
) {
  await env.DB.prepare(
    `INSERT INTO local_budget_cache (user_id, payload_json, synced_from_google, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       payload_json = excluded.payload_json,
       synced_from_google = excluded.synced_from_google,
       updated_at = excluded.updated_at`
  )
    .bind(userId, JSON.stringify(snapshot), syncedFromGoogle ? 1 : 0, snapshot.lastSyncedAt)
    .run();
}

async function fetchSheetValues(
  env: Env,
  userId: string,
  sheetId: string,
  range: string,
  valueRenderOption: 'FORMATTED_VALUE' | 'FORMULA' = 'FORMATTED_VALUE'
): Promise<string[][]> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(range)}?valueRenderOption=${valueRenderOption}`;
  const res = await googleApiFetch<{ values?: string[][] }>(env, userId, url);
  return res.values || [];
}

async function fetchBudgetFromGoogle(env: Env, userId: string, sheetId: string): Promise<BudgetSnapshot> {
  const [summaryRows, expenseRows, incomeRows] = await Promise.all([
    fetchSheetValues(env, userId, sheetId, `'Summary & Budget'!A1:J60`, 'FORMATTED_VALUE'),
    fetchSheetValues(env, userId, sheetId, `'Expense Log'!A1:E1000`, 'FORMATTED_VALUE'),
    fetchSheetValues(env, userId, sheetId, `'Income Log'!A1:D1000`, 'FORMATTED_VALUE'),
  ]);

  const expenses: ExpenseEntry[] = [];
  for (let i = 1; i < expenseRows.length; i++) {
    const r = expenseRows[i];
    if (!r || (!r[0] && !r[1] && !r[2] && !r[4])) continue;
    const amtVal = parseNumber(r[4]);
    const dateVal = String(r[0] || '').trim();
    const descVal = String(r[2] || '').trim();
    if (!dateVal && !descVal && amtVal === 0) continue;
    expenses.push({
      rowNumber: i + 1,
      date: dateVal,
      category: String(r[1] || '').trim() || 'Miscellaneous',
      description: descVal,
      paymentMethod: String(r[3] || '').trim() || 'Cash',
      amount: amtVal,
    });
  }

  const incomes: IncomeEntry[] = [];
  for (let i = 1; i < incomeRows.length; i++) {
    const r = incomeRows[i];
    if (!r || (!r[0] && !r[1] && !r[2] && !r[3])) continue;
    const amtVal = parseNumber(r[3]);
    const dateVal = String(r[0] || '').trim();
    const notesVal = String(r[2] || '').trim();
    if (!dateVal && !notesVal && amtVal === 0) continue;
    incomes.push({
      rowNumber: i + 1,
      date: dateVal,
      source: String(r[1] || '').trim() || 'Other',
      notes: notesVal,
      amount: amtVal,
    });
  }

  expenses.sort((a, b) => b.rowNumber - a.rowNumber);
  incomes.sort((a, b) => b.rowNumber - a.rowNumber);

  let plannedColIdx = 1;
  for (const row of summaryRows) {
    const idx = row.findIndex(
      (cell) => /planned|budget/i.test(String(cell || '')) && !/remaining|summary/i.test(String(cell || ''))
    );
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

  await writeCachedBudget(env, userId, snapshot, true);
  return snapshot;
}

async function deleteSheetRow(env: Env, userId: string, sheetId: string, tabName: string, rowNumber: number) {
  const meta = await googleApiFetch<{
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  }>(
    env,
    userId,
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}?fields=sheets.properties(sheetId,title)`
  );
  const sheetTab = meta.sheets?.find((s) => s.properties?.title === tabName);
  const gid = sheetTab?.properties?.sheetId;
  if (gid === undefined || gid === null) {
    throw new Error(`Could not find tab "${tabName}" in spreadsheet.`);
  }
  await googleApiFetch(
    env,
    userId,
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
    {
      method: 'POST',
      body: JSON.stringify({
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
      }),
    }
  );
}

budgetRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user')!;
  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured && sheetId) {
    try {
      return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync with Google Sheets';
      return c.json(await readCachedBudget(c.env, user.id, sheetId, true, msg));
    }
  }

  return c.json(await readCachedBudget(c.env, user.id, sheetId, googleStatus.connected));
});

budgetRoutes.post('/parse', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({ text: z.string().trim().min(2) });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Enter an expense or income description to parse.' }, 400);
  const today = new Date().toISOString().slice(0, 10);
  const entry = await parseBudgetInput(c.env, user.id, parsed.data.text, today);
  return c.json({ entry });
});

const expenseSchema = z.object({
  date: z.string().min(4),
  category: z.enum(BUDGET_CATEGORIES),
  description: z.string().trim().min(1).max(300),
  paymentMethod: z.enum(PAYMENT_METHODS),
  amount: z.number().positive(),
});

budgetRoutes.post('/expenses', requireAuth, async (c) => {
  const user = c.get('user')!;
  const parsed = expenseSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid expense entry.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    await googleApiFetch(
      c.env,
      user.id,
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values/${encodeURIComponent("'Expense Log'!A:E")}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({
          values: [
            [
              parsed.data.date,
              parsed.data.category,
              parsed.data.description,
              parsed.data.paymentMethod,
              parsed.data.amount,
            ],
          ],
        }),
      }
    );
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId), 201);
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const nextRow = cached.expenses.reduce((m, e) => Math.max(m, e.rowNumber), 1) + 1;
  const expenses = [...cached.expenses, { rowNumber: nextRow, ...parsed.data }].sort(
    (a, b) => b.rowNumber - a.rowNumber
  );
  const categories = cached.categories.map((cat) => {
    const actual = expenses.filter((e) => e.category === cat.category).reduce((s, e) => s + e.amount, 0);
    return { ...cat, actual, remaining: cat.planned - actual };
  });
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    categories,
    expenses,
    totals: computeTotals(categories, expenses, cached.incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next, 201);
});

budgetRoutes.put('/expenses/:rowNumber', requireAuth, async (c) => {
  const user = c.get('user')!;
  const rowNumber = Number(c.req.param('rowNumber'));
  if (!Number.isInteger(rowNumber) || rowNumber < 2) return c.json({ error: 'Invalid row number.' }, 400);
  const parsed = expenseSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid expense entry.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    const range = `'Expense Log'!A${rowNumber}:E${rowNumber}`;
    await googleApiFetch(
      c.env,
      user.id,
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [
            [
              parsed.data.date,
              parsed.data.category,
              parsed.data.description,
              parsed.data.paymentMethod,
              parsed.data.amount,
            ],
          ],
        }),
      }
    );
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const expenses = cached.expenses
    .map((e) => (e.rowNumber === rowNumber ? { rowNumber, ...parsed.data } : e))
    .sort((a, b) => b.rowNumber - a.rowNumber);
  const categories = cached.categories.map((cat) => {
    const actual = expenses.filter((e) => e.category === cat.category).reduce((s, e) => s + e.amount, 0);
    return { ...cat, actual, remaining: cat.planned - actual };
  });
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    categories,
    expenses,
    totals: computeTotals(categories, expenses, cached.incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next);
});

budgetRoutes.delete('/expenses/:rowNumber', requireAuth, async (c) => {
  const user = c.get('user')!;
  const rowNumber = Number(c.req.param('rowNumber'));
  if (!Number.isInteger(rowNumber) || rowNumber < 2) return c.json({ error: 'Invalid row number.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    await deleteSheetRow(c.env, user.id, sheetId, 'Expense Log', rowNumber);
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const expenses = cached.expenses
    .filter((e) => e.rowNumber !== rowNumber)
    .sort((a, b) => b.rowNumber - a.rowNumber);
  const categories = cached.categories.map((cat) => {
    const actual = expenses.filter((e) => e.category === cat.category).reduce((s, e) => s + e.amount, 0);
    return { ...cat, actual, remaining: cat.planned - actual };
  });
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    categories,
    expenses,
    totals: computeTotals(categories, expenses, cached.incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next);
});

const incomeSchema = z.object({
  date: z.string().min(4),
  source: z.enum(INCOME_SOURCES),
  notes: z.string().trim().max(300).default(''),
  amount: z.number().positive(),
});

budgetRoutes.post('/incomes', requireAuth, async (c) => {
  const user = c.get('user')!;
  const parsed = incomeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid income entry.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    await googleApiFetch(
      c.env,
      user.id,
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values/${encodeURIComponent("'Income Log'!A:D")}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({
          values: [[parsed.data.date, parsed.data.source, parsed.data.notes, parsed.data.amount]],
        }),
      }
    );
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId), 201);
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const nextRow = cached.incomes.reduce((m, i) => Math.max(m, i.rowNumber), 1) + 1;
  const incomes = [...cached.incomes, { rowNumber: nextRow, ...parsed.data }].sort(
    (a, b) => b.rowNumber - a.rowNumber
  );
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    incomes,
    totals: computeTotals(cached.categories, cached.expenses, incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next, 201);
});

budgetRoutes.put('/incomes/:rowNumber', requireAuth, async (c) => {
  const user = c.get('user')!;
  const rowNumber = Number(c.req.param('rowNumber'));
  if (!Number.isInteger(rowNumber) || rowNumber < 2) return c.json({ error: 'Invalid row number.' }, 400);
  const parsed = incomeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid income entry.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    const range = `'Income Log'!A${rowNumber}:D${rowNumber}`;
    await googleApiFetch(
      c.env,
      user.id,
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [[parsed.data.date, parsed.data.source, parsed.data.notes, parsed.data.amount]],
        }),
      }
    );
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const incomes = cached.incomes
    .map((i) => (i.rowNumber === rowNumber ? { rowNumber, ...parsed.data } : i))
    .sort((a, b) => b.rowNumber - a.rowNumber);
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    incomes,
    totals: computeTotals(cached.categories, cached.expenses, incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next);
});

budgetRoutes.delete('/incomes/:rowNumber', requireAuth, async (c) => {
  const user = c.get('user')!;
  const rowNumber = Number(c.req.param('rowNumber'));
  if (!Number.isInteger(rowNumber) || rowNumber < 2) return c.json({ error: 'Invalid row number.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    await deleteSheetRow(c.env, user.id, sheetId, 'Income Log', rowNumber);
    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const incomes = cached.incomes
    .filter((i) => i.rowNumber !== rowNumber)
    .sort((a, b) => b.rowNumber - a.rowNumber);
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    incomes,
    totals: computeTotals(cached.categories, cached.expenses, incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next);
});

budgetRoutes.put('/planned', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    category: z.enum(BUDGET_CATEGORIES),
    planned: z.number().min(0),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid planned budget payload.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);
  const sheetId = settings.budget_sheet_id;
  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);

  if (googleStatus.connected && googleStatus.oauthConfigured) {
    // Formula-safe: ALWAYS read with FORMULA first so SUMIFS/SUM/SPARKLINE are never overwritten.
    const rows = await fetchSheetValues(c.env, user.id, sheetId, `'Summary & Budget'!A1:J60`, 'FORMULA');

    let plannedColIdx = 1;
    for (const row of rows) {
      const idx = row.findIndex(
        (cell) => /planned|budget/i.test(String(cell || '')) && !/remaining|summary/i.test(String(cell || ''))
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
      return c.json(
        { error: `Could not locate category "${parsed.data.category}" on the Summary & Budget tab.` },
        404
      );
    }

    const existingVal = String(rows[targetRowIdx][targetColIdx] ?? '').trim();
    if (existingVal.startsWith('=')) {
      return c.json(
        {
          error: `Safety block: cell ${columnIndexToLetter(targetColIdx)}${
            targetRowIdx + 1
          } contains a formula (${existingVal}) and will not be overwritten.`,
        },
        409
      );
    }

    const cellA1 = `'Summary & Budget'!${columnIndexToLetter(targetColIdx)}${targetRowIdx + 1}`;
    await googleApiFetch(
      c.env,
      user.id,
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values/${encodeURIComponent(cellA1)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [[parsed.data.planned]] }),
      }
    );

    return c.json(await fetchBudgetFromGoogle(c.env, user.id, sheetId));
  }

  const cached = await readCachedBudget(c.env, user.id, sheetId, false);
  const categories = cached.categories.map((cat) =>
    cat.category === parsed.data.category
      ? { ...cat, planned: parsed.data.planned, remaining: parsed.data.planned - cat.actual }
      : cat
  );
  const next: BudgetSnapshot = {
    ...cached,
    source: 'cache',
    lastSyncedAt: new Date().toISOString(),
    categories,
    totals: computeTotals(categories, cached.expenses, cached.incomes),
  };
  await writeCachedBudget(c.env, user.id, next, false);
  return c.json(next);
});
