import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, formatLKR, getTodayIso } from '../services/api';
import { getCached, setCached } from '../services/cache';
import {
  BUDGET_CATEGORIES,
  INCOME_SOURCES,
  PAYMENT_METHODS,
  type BudgetCategory,
  type BudgetSnapshot,
  type ExpenseEntry,
  type IncomeEntry,
  type IncomeSource,
  type ParsedBudgetEntry,
  type PaymentMethod,
} from '../types';

const PIE_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#64748b'];

export function BudgetPage() {
  const [tab, setTab] = useState<'summary' | 'expenses' | 'income'>('summary');
  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [catFilter, setCatFilter] = useState('all');
  const [payFilter, setPayFilter] = useState('all');
  const [search, setSearch] = useState('');

  // AI quick parse
  const [aiInput, setAiInput] = useState('');
  const [parsing, setParsing] = useState(false);

  // Expense form modal
  const [showExpModal, setShowExpModal] = useState(false);
  const [editExpRow, setEditExpRow] = useState<number | null>(null);
  const [expDate, setExpDate] = useState(getTodayIso());
  const [expCategory, setExpCategory] = useState<BudgetCategory>('Food & Dining');
  const [expDesc, setExpDesc] = useState('');
  const [expPay, setExpPay] = useState<PaymentMethod>('Cash');
  const [expAmount, setExpAmount] = useState('');

  // Income form modal
  const [showIncModal, setShowIncModal] = useState(false);
  const [editIncRow, setEditIncRow] = useState<number | null>(null);
  const [incDate, setIncDate] = useState(getTodayIso());
  const [incSource, setIncSource] = useState<IncomeSource>('Allowance');
  const [incNotes, setIncNotes] = useState('');
  const [incAmount, setIncAmount] = useState('');

  // Planned budget inline edit
  const [editPlannedCat, setEditPlannedCat] = useState<string | null>(null);
  const [editPlannedVal, setEditPlannedVal] = useState('');

  const loadBudget = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<BudgetSnapshot>('/api/budget');
      setBudget(res);
      void setCached('budget', res);
    } catch (err) {
      const cached = await getCached<BudgetSnapshot>('budget');
      if (cached) setBudget(cached);
      setError(err instanceof Error ? err.message : 'Failed to load budget.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBudget();
  }, []);

  const handleAiParse = async () => {
    if (!aiInput.trim()) return;
    setParsing(true);
    setError(null);
    try {
      const res = await apiFetch<{ entry: ParsedBudgetEntry }>('/api/budget/parse', {
        method: 'POST',
        body: JSON.stringify({ text: aiInput }),
      });
      const e = res.entry;
      if (e.actionType === 'income') {
        setEditIncRow(null);
        setIncDate(e.date);
        setIncSource(e.categoryOrSource as IncomeSource);
        setIncNotes(e.description);
        setIncAmount(String(e.amount || ''));
        setShowIncModal(true);
      } else {
        setEditExpRow(null);
        setExpDate(e.date);
        setExpCategory(e.categoryOrSource as BudgetCategory);
        setExpDesc(e.description);
        setExpPay((e.paymentMethod as PaymentMethod) || 'Cash');
        setExpAmount(String(e.amount || ''));
        setShowExpModal(true);
      }
      setAiInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse with Gemini.');
    } finally {
      setParsing(false);
    }
  };

  const openNewExpense = () => {
    setEditExpRow(null);
    setExpDate(getTodayIso());
    setExpCategory('Food & Dining');
    setExpDesc('');
    setExpPay('Cash');
    setExpAmount('');
    setShowExpModal(true);
  };

  const openEditExpense = (e: ExpenseEntry) => {
    setEditExpRow(e.rowNumber);
    setExpDate(e.date);
    setExpCategory((BUDGET_CATEGORIES as readonly string[]).includes(e.category) ? (e.category as BudgetCategory) : 'Miscellaneous');
    setExpDesc(e.description);
    setExpPay((PAYMENT_METHODS as readonly string[]).includes(e.paymentMethod) ? (e.paymentMethod as PaymentMethod) : 'Cash');
    setExpAmount(String(e.amount));
    setShowExpModal(true);
  };

  const saveExpense = async () => {
    const amount = Number(expAmount);
    if (!expDesc.trim() || !Number.isFinite(amount) || amount <= 0) {
      setError('Please enter a valid description and positive LKR amount.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const path = editExpRow ? `/api/budget/expenses/${editExpRow}` : '/api/budget/expenses';
      const method = editExpRow ? 'PUT' : 'POST';
      const updated = await apiFetch<BudgetSnapshot>(path, {
        method,
        body: JSON.stringify({
          date: expDate,
          category: expCategory,
          description: expDesc.trim(),
          paymentMethod: expPay,
          amount,
        }),
      });
      setBudget(updated);
      void setCached('budget', updated);
      setShowExpModal(false);
      setNotice(editExpRow ? 'Expense updated.' : 'Expense logged.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save expense.');
    } finally {
      setSaving(false);
    }
  };

  const deleteExpense = async (rowNumber: number) => {
    if (!confirm('Delete this expense row?')) return;
    setError(null);
    try {
      const updated = await apiFetch<BudgetSnapshot>(`/api/budget/expenses/${rowNumber}`, {
        method: 'DELETE',
      });
      setBudget(updated);
      void setCached('budget', updated);
      setNotice('Expense deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete expense.');
    }
  };

  const openNewIncome = () => {
    setEditIncRow(null);
    setIncDate(getTodayIso());
    setIncSource('Allowance');
    setIncNotes('');
    setIncAmount('');
    setShowIncModal(true);
  };

  const openEditIncome = (inc: IncomeEntry) => {
    setEditIncRow(inc.rowNumber);
    setIncDate(inc.date);
    setIncSource((INCOME_SOURCES as readonly string[]).includes(inc.source) ? (inc.source as IncomeSource) : 'Other');
    setIncNotes(inc.notes);
    setIncAmount(String(inc.amount));
    setShowIncModal(true);
  };

  const saveIncome = async () => {
    const amount = Number(incAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Please enter a valid positive LKR amount.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const path = editIncRow ? `/api/budget/incomes/${editIncRow}` : '/api/budget/incomes';
      const method = editIncRow ? 'PUT' : 'POST';
      const updated = await apiFetch<BudgetSnapshot>(path, {
        method,
        body: JSON.stringify({
          date: incDate,
          source: incSource,
          notes: incNotes.trim(),
          amount,
        }),
      });
      setBudget(updated);
      void setCached('budget', updated);
      setShowIncModal(false);
      setNotice(editIncRow ? 'Income updated.' : 'Income logged.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save income.');
    } finally {
      setSaving(false);
    }
  };

  const deleteIncome = async (rowNumber: number) => {
    if (!confirm('Delete this income row?')) return;
    setError(null);
    try {
      const updated = await apiFetch<BudgetSnapshot>(`/api/budget/incomes/${rowNumber}`, {
        method: 'DELETE',
      });
      setBudget(updated);
      void setCached('budget', updated);
      setNotice('Income deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete income.');
    }
  };

  const savePlannedBudget = async (category: string) => {
    const val = Number(editPlannedVal);
    if (!Number.isFinite(val) || val < 0) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await apiFetch<BudgetSnapshot>('/api/budget/planned', {
        method: 'PUT',
        body: JSON.stringify({ category, planned: val }),
      });
      setBudget(updated);
      void setCached('budget', updated);
      setEditPlannedCat(null);
      setNotice(`Updated planned budget for ${category}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update planned budget.');
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    if (!budget) return;
    const header = 'Date,Category,Description,Payment Method,Amount (LKR)\n';
    const rows = budget.expenses
      .map(
        (e) =>
          `"${e.date}","${e.category}","${e.description.replace(/"/g, '""')}","${e.paymentMethod}",${e.amount}`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dayflow-expenses-${getTodayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredExpenses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...(budget?.expenses || [])]
      .filter((e) => {
        if (catFilter !== 'all' && e.category !== catFilter) return false;
        if (payFilter !== 'all' && e.paymentMethod !== payFilter) return false;
        if (q && !`${e.description} ${e.category} ${e.date}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.rowNumber - a.rowNumber);
  }, [budget, catFilter, payFilter, search]);

  const sortedIncomes = useMemo(() => {
    return [...(budget?.incomes || [])].sort((a, b) => b.rowNumber - a.rowNumber);
  }, [budget]);

  const pieData = (budget?.categories || [])
    .filter((c) => c.actual > 0)
    .map((c) => ({ name: c.category, value: c.actual }));

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-medium ${
              budget?.source === 'google'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
            }`}
          >
            {budget?.source === 'google' ? 'Live Google Sheet Sync' : 'Local Cache Mode'}
          </span>
          {budget?.sheetId && (
            <a
              href={`https://docs.google.com/spreadsheets/d/${budget.sheetId}/edit`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Open Google Sheet <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBudget()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Sync Now
          </button>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            CSV
          </button>
          <button
            type="button"
            onClick={openNewIncome}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Income
          </button>
          <button
            type="button"
            onClick={openNewExpense}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Expense
          </button>
        </div>
      </div>

      {/* Gemini Quick Natural-Language Parse Bar */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3 flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={aiInput}
          onChange={(e) => setAiInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleAiParse();
          }}
          placeholder='AI quick add: e.g. "Spent 650 on kottu by LankaQR" or "Got 5000 from tutoring"'
          className="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <button
          type="button"
          disabled={parsing || !aiInput.trim()}
          onClick={() => void handleAiParse()}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/20 dark:text-indigo-300 disabled:opacity-50 cursor-pointer"
        >
          {parsing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          Parse
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}
      {budget?.syncError && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-sm text-amber-800 dark:text-amber-200">
          Sheet sync fallback: {budget.syncError}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-sm text-emerald-700 dark:text-emerald-200">
          {notice}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
          <div className="text-xs text-slate-500">Total Income</div>
          <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {formatLKR(budget?.totals.totalIncome || 0)}
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
          <div className="text-xs text-slate-500">Total Expenses</div>
          <div className="text-xl font-bold text-rose-600 dark:text-rose-400 mt-1">
            {formatLKR(budget?.totals.totalExpenses || 0)}
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
          <div className="text-xs text-slate-500">Net Balance</div>
          <div className="text-xl font-bold mt-1">{formatLKR(budget?.totals.netBalance || 0)}</div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
          <div className="text-xs text-slate-500">Remaining Budget</div>
          <div className="text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {formatLKR(budget?.totals.remainingBudget || 0)}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 w-fit">
        {(['summary', 'expenses', 'income'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              tab === t
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            {t === 'summary' ? 'Summary & Budget' : t === 'expenses' ? `Expense Log (${budget?.expenses.length || 0})` : `Income Log (${budget?.incomes.length || 0})`}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'summary' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Categories Progress & Formula-Safe Edit */}
          <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4">
            <h3 className="font-semibold text-base">Planned vs. Actual (LKR)</h3>
            <div className="space-y-4">
              {(budget?.categories || []).map((c) => {
                const pct = c.planned > 0 ? Math.min(100, Math.round((c.actual / c.planned) * 100)) : 0;
                const over = c.planned > 0 && c.actual > c.planned;
                return (
                  <div key={c.category} className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm gap-2">
                      <span className="font-medium">{c.category}</span>
                      <div className="flex items-center gap-2 text-xs">
                        <span className={over ? 'text-rose-600 font-semibold' : 'text-slate-600 dark:text-slate-300'}>
                          {formatLKR(c.actual)}
                        </span>
                        <span className="text-slate-400">/</span>
                        {editPlannedCat === c.category ? (
                          <span className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              value={editPlannedVal}
                              onChange={(e) => setEditPlannedVal(e.target.value)}
                              className="w-20 px-1.5 py-0.5 rounded border border-indigo-400 bg-transparent text-xs"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => void savePlannedBudget(c.category)}
                              className="px-2 py-0.5 rounded bg-indigo-600 text-white cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditPlannedCat(null)}
                              className="px-1 text-slate-400 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditPlannedCat(c.category);
                              setEditPlannedVal(String(c.planned));
                            }}
                            className="inline-flex items-center gap-1 text-slate-500 hover:text-indigo-600 cursor-pointer"
                            title="Edit Planned Budget (formula-safe)"
                          >
                            {formatLKR(c.planned)}
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          over ? 'bg-rose-500' : pct > 75 ? 'bg-amber-500' : 'bg-indigo-500'
                        }`}
                        style={{ width: `${c.planned > 0 ? pct : c.actual > 0 ? 100 : 0}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Charts */}
          <div className="lg:col-span-5 space-y-5">
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
              <h3 className="font-semibold text-base mb-3">Spending Breakdown</h3>
              {pieData.length === 0 ? (
                <p className="text-xs text-slate-500 py-10 text-center">No expenses logged yet.</p>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={80} paddingAngle={2}>
                        {pieData.map((_entry, idx) => (
                          <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(val: number) => formatLKR(val)} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
              <h3 className="font-semibold text-base mb-3">Planned vs Actual Chart</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={(budget?.categories || []).map((c) => ({ name: c.category.split(' ')[0], Planned: c.planned, Actual: c.actual }))}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip formatter={(val: number) => formatLKR(val)} />
                    <Bar dataKey="Planned" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Actual" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'expenses' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden">
          <div className="p-4 flex flex-wrap gap-2 border-b border-slate-200/80 dark:border-slate-800">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search description..."
              className="px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 text-sm flex-1 min-w-[160px]"
            />
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 text-sm"
            >
              <option value="all">All Categories</option>
              {BUDGET_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={payFilter}
              onChange={(e) => setPayFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 text-sm"
            >
              <option value="all">All Payments</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Category</th>
                  <th className="px-4 py-3 text-left">Description</th>
                  <th className="px-4 py-3 text-left">Payment</th>
                  <th className="px-4 py-3 text-right">Amount (LKR)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No expenses found.
                    </td>
                  </tr>
                ) : (
                  filteredExpenses.map((e) => (
                    <tr key={e.rowNumber} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 whitespace-nowrap">{e.date}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{e.category}</td>
                      <td className="px-4 py-3">{e.description}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs text-slate-500">{e.paymentMethod}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-right font-semibold">{formatLKR(e.amount)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <button
                          type="button"
                          onClick={() => openEditExpense(e)}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteExpense(e.rowNumber)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'income' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Source</th>
                  <th className="px-4 py-3 text-left">Notes</th>
                  <th className="px-4 py-3 text-right">Amount (LKR)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sortedIncomes.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No income entries found.
                    </td>
                  </tr>
                ) : (
                  sortedIncomes.map((inc) => (
                    <tr key={inc.rowNumber} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 whitespace-nowrap">{inc.date}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{inc.source}</td>
                      <td className="px-4 py-3">{inc.notes}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-right font-semibold text-emerald-600 dark:text-emerald-400">
                        {formatLKR(inc.amount)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <button
                          type="button"
                          onClick={() => openEditIncome(inc)}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteIncome(inc.rowNumber)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Expense Modal */}
      {showExpModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">{editExpRow ? 'Edit Expense' : 'Add Expense'}</h3>
              <button type="button" onClick={() => setShowExpModal(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <input type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
              <select value={expCategory} onChange={(e) => setExpCategory(e.target.value as BudgetCategory)} className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                {BUDGET_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="text" value={expDesc} onChange={(e) => setExpDesc(e.target.value)} placeholder="Description (e.g. Kottu dinner)" className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
              <select value={expPay} onChange={(e) => setExpPay(e.target.value as PaymentMethod)} className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <input type="number" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} placeholder="Amount in LKR" className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowExpModal(false)} className="px-4 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 cursor-pointer">Cancel</button>
              <button type="button" disabled={saving} onClick={() => void saveExpense()} className="px-4 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer">
                {saving ? 'Saving...' : 'Save Expense'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Income Modal */}
      {showIncModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">{editIncRow ? 'Edit Income' : 'Add Income'}</h3>
              <button type="button" onClick={() => setShowIncModal(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <input type="date" value={incDate} onChange={(e) => setIncDate(e.target.value)} className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
              <select value={incSource} onChange={(e) => setIncSource(e.target.value as IncomeSource)} className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                {INCOME_SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <input type="text" value={incNotes} onChange={(e) => setIncNotes(e.target.value)} placeholder="Notes" className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
              <input type="number" value={incAmount} onChange={(e) => setIncAmount(e.target.value)} placeholder="Amount in LKR" className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowIncModal(false)} className="px-4 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 cursor-pointer">Cancel</button>
              <button type="button" disabled={saving} onClick={() => void saveIncome()} className="px-4 py-2 rounded-xl text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer">
                {saving ? 'Saving...' : 'Save Income'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
