import { useEffect, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Loader2,
  Search,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiFetch, formatShortDate } from '../services/api';
import { getCached, setCached } from '../services/cache';
import type { RapidTeachLesson } from '../types';

export function RapidTeachPage() {
  const [lessons, setLessons] = useState<RapidTeachLesson[]>([]);
  const [duration, setDuration] = useState<1 | 2 | 3>(2);
  const [hint, setHint] = useState('');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'bookmarked' | 'mastered'>('all');
  const [active, setActive] = useState<RapidTeachLesson | null>(null);
  const [generating, setGenerating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLessons = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ lessons: RapidTeachLesson[] }>('/api/rapid-teach');
      setLessons(res.lessons);
      void setCached('lessons', res.lessons);
      if (res.lessons.length > 0 && !active) setActive(res.lessons[0]);
    } catch (err) {
      const cached = await getCached<RapidTeachLesson[]>('lessons');
      if (cached) {
        setLessons(cached);
        if (cached.length > 0 && !active) setActive(cached[0]);
      }
      setError(err instanceof Error ? err.message : 'Failed to load lessons.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLessons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await apiFetch<{ lesson: RapidTeachLesson }>('/api/rapid-teach/generate', {
        method: 'POST',
        body: JSON.stringify({ durationMinutes: duration, hint: hint.trim() || undefined }),
      });
      setLessons((prev) => [res.lesson, ...prev]);
      setActive(res.lesson);
      setHint('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate Rapid Teach lesson.');
    } finally {
      setGenerating(false);
    }
  };

  const toggleField = async (
    lesson: RapidTeachLesson,
    field: 'isBookmarked' | 'isMastered'
  ) => {
    const res = await apiFetch<{ lesson: RapidTeachLesson }>(`/api/rapid-teach/${lesson.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ [field]: !lesson[field] }),
    });
    setLessons((prev) => prev.map((l) => (l.id === lesson.id ? res.lesson : l)));
    if (active?.id === lesson.id) setActive(res.lesson);
  };

  const deleteLesson = async (id: string) => {
    await apiFetch(`/api/rapid-teach/${id}`, { method: 'DELETE' });
    setLessons((prev) => prev.filter((l) => l.id !== id));
    if (active?.id === id) setActive(null);
  };

  const q = search.trim().toLowerCase();
  const filtered = lessons.filter((l) => {
    if (filterMode === 'bookmarked' && !l.isBookmarked) return false;
    if (filterMode === 'mastered' && !l.isMastered) return false;
    if (q && !`${l.topic} ${l.concept} ${l.hint || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Launcher Card */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-950 text-white p-5 md:p-6 shadow-md space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-400" />
              Rapid Teach Micro-Lesson
            </h2>
            <p className="text-xs text-slate-300 mt-1">
              Dynamically scans your recent notes, journal reviews, and goals — never repeats past topics.
            </p>
          </div>
          <div className="flex gap-1 bg-white/10 p-1 rounded-xl shrink-0">
            {([1, 2, 3] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDuration(m)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  duration === m ? 'bg-indigo-500 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                {m} min
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleGenerate();
            }}
            placeholder='Optional focus hint (e.g. "C pointers", "English", or leave blank)'
            className="flex-1 px-4 py-2.5 rounded-xl bg-white/10 border border-white/15 text-sm text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerate()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 font-semibold text-sm transition-colors cursor-pointer"
          >
            {generating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {generating ? 'Generating...' : 'Teach Me'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Active 4-Part Lesson Card */}
        <div className="lg:col-span-7">
          {active ? (
            <article className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-6 space-y-5 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                      {active.durationMinutes} min read
                    </span>
                    {active.hint && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        Hint: {active.hint}
                      </span>
                    )}
                  </div>
                  <h3 className="text-xl font-bold">{active.topic}</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">{formatShortDate(active.createdAt)}</p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void toggleField(active, 'isBookmarked')}
                    className={`p-2 rounded-lg cursor-pointer ${
                      active.isBookmarked
                        ? 'text-amber-500 bg-amber-50 dark:bg-amber-500/15'
                        : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                    title="Bookmark"
                  >
                    <Bookmark className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleField(active, 'isMastered')}
                    className={`p-2 rounded-lg cursor-pointer ${
                      active.isMastered
                        ? 'text-emerald-500 bg-emerald-50 dark:bg-emerald-500/15'
                        : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                    title="Mark as Mastered"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteLesson(active.id)}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                    title="Delete"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-4 text-sm">
                <section className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/50">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-1">
                    The Concept
                  </h4>
                  <p className="leading-relaxed">{active.concept}</p>
                </section>

                <section className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400 mb-1">
                    Why It Matters to You
                  </h4>
                  <p className="leading-relaxed">{active.whyItMatters}</p>
                </section>

                <section className="p-4 rounded-xl bg-slate-900 text-slate-100">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 mb-2">
                    Quick Example
                  </h4>
                  <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">
                    {active.quickExample}
                  </pre>
                </section>

                <section className="p-4 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/50">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 mb-1">
                    One-Line Check
                  </h4>
                  <p className="font-medium">{active.oneLineCheck}</p>
                </section>
              </div>
            </article>
          ) : (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-10 text-center text-slate-500">
              {loading ? 'Loading lessons...' : 'Click "Teach Me" above to launch your first micro-lesson!'}
            </div>
          )}
        </div>

        {/* Library Sidebar */}
        <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-sm">Lesson Library ({lessons.length})</h3>
            <div className="flex gap-1 text-[11px]">
              {(['all', 'bookmarked', 'mastered'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setFilterMode(m)}
                  className={`px-2 py-0.5 rounded-full capitalize cursor-pointer ${
                    filterMode === m
                      ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                      : 'text-slate-500'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search past lessons..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
            {filtered.map((lesson) => (
              <button
                key={lesson.id}
                type="button"
                onClick={() => setActive(lesson)}
                className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                  active?.id === lesson.id
                    ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200 dark:border-indigo-500/30'
                    : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm truncate">{lesson.topic}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    {lesson.isBookmarked && <Bookmark className="w-3 h-3 text-amber-500" />}
                    {lesson.isMastered && <CheckCircle2 className="w-3 h-3 text-emerald-500" />}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">{lesson.concept}</p>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
