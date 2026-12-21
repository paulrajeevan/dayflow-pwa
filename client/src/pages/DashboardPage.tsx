import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  ExternalLink,
  FileText,
  Settings,
  Sparkles,
  StickyNote,
  Wallet,
  Zap,
} from 'lucide-react';
import { apiFetch, formatLKR, formatShortDate, getTodayIso } from '../services/api';
import { getCached, setCached } from '../services/cache';
import type {
  AppSettings,
  BudgetSnapshot,
  DailyReview,
  DocsResponse,
  KeepNote,
} from '../types';

export function DashboardPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [docsData, setDocsData] = useState<DocsResponse | null>(null);
  const [notes, setNotes] = useState<KeepNote[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      const [cBudget, cDocs, cNotes] = await Promise.all([
        getCached<BudgetSnapshot>('budget'),
        getCached<DocsResponse>('docs'),
        getCached<KeepNote[]>('notes'),
      ]);
      if (active) {
        if (cBudget) setBudget(cBudget);
        if (cDocs) setDocsData(cDocs);
        if (cNotes) setNotes(cNotes);
      }

      const [sRes, bRes, dRes, nRes] = await Promise.allSettled([
        apiFetch<AppSettings>('/api/settings'),
        apiFetch<BudgetSnapshot>('/api/budget'),
        apiFetch<DocsResponse>('/api/docs'),
        apiFetch<{ notes: KeepNote[] }>('/api/notes'),
      ]);

      if (!active) return;
      if (sRes.status === 'fulfilled') setSettings(sRes.value);
      if (bRes.status === 'fulfilled') {
        setBudget(bRes.value);
        void setCached('budget', bRes.value);
      }
      if (dRes.status === 'fulfilled') {
        setDocsData(dRes.value);
        void setCached('docs', dRes.value);
      }
      if (nRes.status === 'fulfilled') {
        setNotes(nRes.value.notes);
        void setCached('notes', nRes.value.notes);
      }
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  const todayIso = getTodayIso();
  const todayNote = notes.find((n) => n.noteDate === todayIso);
  const latestReview: DailyReview | undefined = docsData?.localReviews?.[0];
  const latestDriveDoc = docsData?.driveDocs?.[0];

  const toggleChecklist = async (review: DailyReview, idx: number) => {
    const nextChecklist = review.checklist.map((item, i) =>
      i === idx ? { ...item, done: !item.done } : item
    );
    try {
      const res = await apiFetch<{ review: DailyReview }>(`/api/docs/reviews/${review.id}/checklist`, {
        method: 'PATCH',
        body: JSON.stringify({ checklist: nextChecklist }),
      });
      setDocsData((prev) =>
        prev
          ? {
              ...prev,
              localReviews: prev.localReviews.map((r) => (r.id === review.id ? res.review : r)),
            }
          : prev
      );
    } catch {
      // ignore
    }
  };

  const spentPercent =
    budget && budget.totals.totalPlanned > 0
      ? Math.min(100, Math.round((budget.totals.totalExpenses / budget.totals.totalPlanned) * 100))
      : 0;

  return (
    <div className="space-y-6">
      {/* Status Banner */}
      <div className="rounded-2xl bg-gradient-to-br from-indigo-600 via-indigo-600 to-sky-600 text-white p-5 md:p-6 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <p className="text-indigo-100 text-xs font-medium uppercase tracking-wider">
              {new Date().toLocaleDateString('en-US', {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
            <h2 className="text-xl md:text-2xl font-bold mt-1">Welcome back to DayFlow Hub</h2>
            <div className="flex flex-wrap items-center gap-2 mt-3">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium ${
                  settings?.google.connected
                    ? 'bg-emerald-400/20 text-emerald-100 border border-emerald-300/30'
                    : 'bg-white/15 text-indigo-100 border border-white/20'
                }`}
              >
                Google: {settings?.google.connected ? settings.google.email || 'Connected' : 'Not Connected'}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium ${
                  settings?.geminiConfigured
                    ? 'bg-emerald-400/20 text-emerald-100 border border-emerald-300/30'
                    : 'bg-white/15 text-indigo-100 border border-white/20'
                }`}
              >
                Gemini AI: {settings?.geminiConfigured ? 'Ready' : 'Key Missing'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              to="/notes"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white text-indigo-700 font-medium text-sm hover:bg-indigo-50 transition-colors"
            >
              <StickyNote className="w-4 h-4" />
              Log Note
            </Link>
            <Link
              to="/rapid-teach"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/15 border border-white/25 text-white font-medium text-sm hover:bg-white/25 transition-colors"
            >
              <Zap className="w-4 h-4" />
              Rapid Teach
            </Link>
            {(!settings?.google.connected || !settings?.geminiConfigured) && (
              <Link
                to="/settings"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-400/25 border border-amber-300/40 text-amber-50 font-medium text-sm hover:bg-amber-400/35 transition-colors"
              >
                <Settings className="w-4 h-4" />
                Finish Setup
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Link
          to="/budget"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Net Balance</span>
            <Wallet className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold mt-2">
            {loading && !budget ? '...' : formatLKR(budget?.totals.netBalance || 0)}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Spent {formatLKR(budget?.totals.totalExpenses || 0)}
            {budget?.totals.totalPlanned ? ` of ${formatLKR(budget.totals.totalPlanned)}` : ''}
          </p>
          {budget && budget.totals.totalPlanned > 0 && (
            <div className="mt-3 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full ${spentPercent > 90 ? 'bg-rose-500' : 'bg-emerald-500'}`}
                style={{ width: `${spentPercent}%` }}
              />
            </div>
          )}
        </Link>

        <Link
          to="/docs"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Journal Docs</span>
            <FileText className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="text-2xl font-bold mt-2">
            {(docsData?.driveDocs.length || 0) + (docsData?.localReviews.length || 0)}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
            {latestDriveDoc
              ? `Latest: ${latestDriveDoc.name}`
              : docsData?.googleConnected
              ? 'No docs in folder yet'
              : 'Connect Google for Drive Docs'}
          </p>
        </Link>

        <Link
          to="/notes"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Notes</span>
            <StickyNote className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold mt-2">{notes.length}</div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
            {todayNote ? `Today logged (${todayNote.content.split('\n').filter(Boolean).length} lines)` : 'No entry for today yet'}
          </p>
        </Link>

        <Link
          to="/rapid-teach"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Micro-Learning</span>
            <Sparkles className="w-4 h-4 text-sky-500" />
          </div>
          <div className="text-lg font-bold mt-2">Rapid Teach</div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 inline-flex items-center gap-1">
            Launch 1–3 min break lesson <ArrowRight className="w-3 h-3" />
          </p>
        </Link>
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Tomorrow's Carry-Over Improvements */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-semibold text-base">Carry-Over Improvements</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {latestReview
                  ? `From review on ${latestReview.reviewDate}`
                  : 'Generated when you finalize a daily journal'}
              </p>
            </div>
            <Link to="/docs" className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
              Open Docs
            </Link>
          </div>

          {latestReview && latestReview.checklist.length > 0 ? (
            <ul className="space-y-2.5">
              {latestReview.checklist.map((item, idx) => (
                <li key={idx}>
                  <button
                    type="button"
                    onClick={() => void toggleChecklist(latestReview, idx)}
                    className="w-full text-left flex items-start gap-2.5 p-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                  >
                    {item.done ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <span
                      className={`text-sm ${
                        item.done ? 'line-through text-slate-400' : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {item.text}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              Finalize today&apos;s notes in <Link to="/docs" className="text-indigo-600 dark:text-indigo-400 underline">Journal Docs</Link> to get actionable items here.
            </div>
          )}
        </section>

        {/* Recent Activity & Drive Quick Links */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-base">Recent Google Drive Docs</h3>
            {settings?.journalFolderId && (
              <a
                href={`https://drive.google.com/drive/folders/${settings.journalFolderId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Open Folder <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {docsData?.driveDocs.length ? (
            <div className="space-y-2">
              {docsData.driveDocs.slice(0, 5).map((doc) => (
                <a
                  key={doc.id}
                  href={doc.webViewLink}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-between p-3 rounded-xl border border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{doc.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Updated {formatShortDate(doc.modifiedTime)}
                      </div>
                    </div>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </a>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400 space-y-2">
              <p>
                {docsData?.googleConnected
                  ? 'No Google Docs found in your configured Journal folder yet.'
                  : 'Connect your Google account in Settings to browse & edit your Journal Docs live.'}
              </p>
              {settings?.budgetSheetId && (
                <a
                  href={`https://docs.google.com/spreadsheets/d/${settings.budgetSheetId}/edit`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                >
                  Open Budget Sheet in Google Sheets <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
