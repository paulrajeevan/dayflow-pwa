import { useEffect, useState, type ChangeEvent } from 'react';
import {
  Archive,
  CloudUpload,
  ExternalLink,
  Loader2,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, getTodayIso } from '../services/api';
import { getCached, setCached } from '../services/cache';
import type { KeepNote } from '../types';

const NOTE_COLORS: Record<string, string> = {
  default: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
  indigo: 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800/60',
  amber: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60',
  emerald: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60',
  sky: 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/60',
  rose: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60',
};

export function NotesPage() {
  const [notes, setNotes] = useState<KeepNote[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Quick composer
  const [composerText, setComposerText] = useState('');
  const [composerTitle, setComposerTitle] = useState('');
  const [appendToDaily, setAppendToDaily] = useState(true);
  const [useAiPolish, setUseAiPolish] = useState(true);
  const [composerColor, setComposerColor] = useState('indigo');
  const [submitting, setSubmitting] = useState(false);

  // Edit modal
  const [editing, setEditing] = useState<KeepNote | null>(null);

  // Import modal
  const [showImport, setShowImport] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  // Syncing state
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const loadNotes = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ notes: KeepNote[] }>(`/api/notes?archived=${showArchived}`);
      setNotes(res.notes);
      if (!showArchived) void setCached('notes', res.notes);
    } catch (err) {
      if (!showArchived) {
        const cached = await getCached<KeepNote[]>('notes');
        if (cached) setNotes(cached);
      }
      setError(err instanceof Error ? err.message : 'Failed to load notes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived]);

  const handleAddNote = async () => {
    if (!composerText.trim()) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ note: KeepNote; appended?: boolean; formattedLine?: string }>(
        '/api/notes',
        {
          method: 'POST',
          body: JSON.stringify({
            title: appendToDaily ? undefined : composerTitle || 'Untitled Note',
            content: composerText,
            color: composerColor,
            appendToDaily,
            useAiPolish,
            noteDate: appendToDaily ? getTodayIso() : null,
          }),
        }
      );
      setComposerText('');
      setComposerTitle('');
      setNotice(
        res.appended
          ? `Appended to ${res.note.title}.`
          : `Saved note "${res.note.title}".`
      );
      void loadNotes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save note.');
    } finally {
      setSubmitting(false);
    }
  };

  const togglePin = async (note: KeepNote) => {
    await apiFetch(`/api/notes/${note.id}`, {
      method: 'PUT',
      body: JSON.stringify({ isPinned: !note.isPinned }),
    });
    void loadNotes();
  };

  const toggleArchive = async (note: KeepNote) => {
    await apiFetch(`/api/notes/${note.id}`, {
      method: 'PUT',
      body: JSON.stringify({ isArchived: !note.isArchived }),
    });
    void loadNotes();
  };

  const deleteNote = async (id: string) => {
    if (!confirm('Delete this note permanently?')) return;
    await apiFetch(`/api/notes/${id}`, { method: 'DELETE' });
    if (editing?.id === id) setEditing(null);
    void loadNotes();
  };

  const saveEdit = async () => {
    if (!editing) return;
    await apiFetch(`/api/notes/${editing.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: editing.title,
        content: editing.content,
        color: editing.color,
      }),
    });
    setEditing(null);
    void loadNotes();
  };

  const syncToDrive = async (note: KeepNote) => {
    setSyncingId(note.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ driveDoc: { webViewLink: string; name: string } }>(
        `/api/notes/${note.id}/sync-drive`,
        { method: 'POST' }
      );
      setNotice(`Synced "${res.driveDoc.name}" to your Google Drive folder.`);
      void loadNotes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync note to Google Drive.');
    } finally {
      setSyncingId(null);
    }
  };

  const finaliseNote = async (note: KeepNote) => {
    setSyncingId(note.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ driveWarning?: string | null; review: { reviewDate: string } }>(
        '/api/docs/finalise',
        {
          method: 'POST',
          body: JSON.stringify({
            date: note.noteDate || getTodayIso(),
            rawLogs: note.content,
            saveToGoogleDocs: true,
          }),
        }
      );
      setNotice(
        res.driveWarning || `Finalized "${note.title}" and saved to Google Docs!`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finalize note.');
    } finally {
      setSyncingId(null);
    }
  };

  const handlePasteImport = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    setError(null);
    try {
      const res = await apiFetch<{ importedCount: number }>('/api/notes/import', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'paste',
          title: importTitle.trim() || undefined,
          text: importText,
        }),
      });
      setShowImport(false);
      setImportText('');
      setImportTitle('');
      setNotice(`Imported ${res.importedCount} Keep note.`);
      void loadNotes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleTakeoutFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setImporting(true);
    setError(null);
    try {
      const items = [];
      for (const file of files) {
        const text = await file.text();
        const json = JSON.parse(text);
        items.push(json);
      }
      const res = await apiFetch<{ importedCount: number }>('/api/notes/import', {
        method: 'POST',
        body: JSON.stringify({ mode: 'takeout-json', items }),
      });
      setShowImport(false);
      setNotice(`Imported ${res.importedCount} Google Keep Takeout notes.`);
      void loadNotes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not parse Keep JSON file(s).');
    } finally {
      setImporting(false);
    }
  };

  const q = search.trim().toLowerCase();
  const filtered = notes.filter(
    (n) =>
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      n.tags.some((t) => t.toLowerCase().includes(q))
  );
  const pinned = filtered.filter((n) => n.isPinned);
  const others = filtered.filter((n) => !n.isPinned);

  const renderNoteCard = (note: KeepNote) => (
    <div
      key={note.id}
      className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 transition-shadow hover:shadow-sm ${
        NOTE_COLORS[note.color] || NOTE_COLORS.default
      }`}
    >
      <div>
        <div className="flex items-start justify-between gap-2 mb-2">
          <button
            type="button"
            onClick={() => setEditing(note)}
            className="text-left font-semibold text-sm hover:underline cursor-pointer"
          >
            {note.title}
          </button>
          <button
            type="button"
            onClick={() => void togglePin(note)}
            className={`p-1 rounded-lg cursor-pointer ${
              note.isPinned ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 hover:text-slate-600'
            }`}
            title={note.isPinned ? 'Unpin' : 'Pin'}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setEditing(note)}
          className="text-left w-full text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed line-clamp-6 cursor-pointer"
        >
          {note.content}
        </button>

        {note.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {note.tags.map((t) => (
              <span
                key={t}
                className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/5 dark:bg-white/10 text-slate-600 dark:text-slate-300"
              >
                {t}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-black/5 dark:border-white/5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={syncingId === note.id}
            onClick={() => void finaliseNote(note)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/10 cursor-pointer disabled:opacity-50"
            title="Finalise into Daily Journal Doc"
          >
            {syncingId === note.id ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Sparkles className="w-3 h-3" />
            )}
            Finalise
          </button>
          <button
            type="button"
            disabled={syncingId === note.id}
            onClick={() => void syncToDrive(note)}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            title="Save as Google Doc in Drive"
          >
            <CloudUpload className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void toggleArchive(note)}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            title={note.isArchived ? 'Unarchive' : 'Archive'}
          >
            <Archive className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void deleteNote(note.id)}
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 cursor-pointer"
            title="Delete"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Consumer Keep info banner */}
      <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
        <span>
          Google restricts the official Keep API to Enterprise Workspace accounts. Use this Keep-style board directly, import notes via Paste / Takeout JSON, or open Google Keep alongside it.
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 text-white font-medium hover:bg-amber-700 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import Keep
          </button>
          <a
            href="https://keep.google.com"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-400/50 font-medium hover:bg-amber-500/10"
          >
            keep.google.com <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>

      {/* Quick Composer */}
      {!showArchived && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4 space-y-3 shadow-sm">
          {!appendToDaily && (
            <input
              type="text"
              value={composerTitle}
              onChange={(e) => setComposerTitle(e.target.value)}
              placeholder="Note title..."
              className="w-full px-3 py-1.5 rounded-lg bg-transparent border border-slate-200 dark:border-slate-800 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          )}
          <textarea
            value={composerText}
            onChange={(e) => setComposerText(e.target.value)}
            rows={2}
            placeholder={
              appendToDaily
                ? 'e.g. "9:20 to 9:30 did the STEM club daily news update WhatsApp post"...'
                : 'Take a note...'
            }
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={appendToDaily}
                  onChange={(e) => setAppendToDaily(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Append to today&apos;s Journal Note
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useAiPolish}
                  onChange={(e) => setUseAiPolish(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Gemini polish + normalizations
              </label>
              <div className="flex items-center gap-1">
                {Object.keys(NOTE_COLORS).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setComposerColor(c)}
                    className={`w-4 h-4 rounded-full border cursor-pointer ${
                      composerColor === c ? 'ring-2 ring-indigo-500 ring-offset-1' : ''
                    } ${
                      c === 'default'
                        ? 'bg-slate-200'
                        : c === 'indigo'
                        ? 'bg-indigo-400'
                        : c === 'amber'
                        ? 'bg-amber-400'
                        : c === 'emerald'
                        ? 'bg-emerald-400'
                        : c === 'sky'
                        ? 'bg-sky-400'
                        : 'bg-rose-400'
                    }`}
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={submitting || !composerText.trim()}
              onClick={() => void handleAddNote()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {appendToDaily ? 'Log Entry' : 'Save Note'}
            </button>
          </div>
        </div>
      )}

      {/* Search & Archive Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes or tags..."
            className="w-full pl-10 pr-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowArchived((v) => !v)}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium border cursor-pointer ${
            showArchived
              ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
          }`}
        >
          <Archive className="w-4 h-4" />
          {showArchived ? 'Viewing Archive' : 'View Archive'}
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-sm text-emerald-700 dark:text-emerald-200">
          {notice}
        </div>
      )}

      {/* Notes Grid */}
      {loading ? (
        <div className="py-12 text-center text-slate-500">Loading notes...</div>
      ) : filtered.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
          No notes found. Log your first daily activity above or import from Google Keep!
        </div>
      ) : (
        <div className="space-y-6">
          {pinned.length > 0 && (
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-3">
                Pinned
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {pinned.map(renderNoteCard)}
              </div>
            </div>
          )}
          {others.length > 0 && (
            <div>
              {pinned.length > 0 && (
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-3">
                  Others
                </h3>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {others.map(renderNoteCard)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">Edit Note</h3>
              <button type="button" onClick={() => setEditing(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium"
            />
            <textarea
              value={editing.content}
              onChange={(e) => setEditing({ ...editing, content: e.target.value })}
              rows={9}
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-4 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void saveEdit()}
                className="px-4 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">Import from Google Keep</h3>
              <button type="button" onClick={() => setShowImport(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Option 1: Paste a Keep Note
              </h4>
              <input
                type="text"
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                placeholder="Optional title (e.g. Journal Notes - December 21, 2026)"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
              />
              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                rows={5}
                placeholder="Paste text copied from Google Keep..."
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
              />
              <button
                type="button"
                disabled={importing || !importText.trim()}
                onClick={() => void handlePasteImport()}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {importing ? 'Importing...' : 'Import Pasted Note'}
              </button>
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Option 2: Bulk Upload Google Takeout JSON
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Select one or more <code>.json</code> files from your Google Takeout Keep export.
              </p>
              <input
                type="file"
                accept=".json,application/json"
                multiple
                onChange={(e) => void handleTakeoutFiles(e)}
                className="block w-full text-xs text-slate-500 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:text-indigo-700 dark:file:bg-indigo-500/20 dark:file:text-indigo-300 file:font-medium hover:file:bg-indigo-100 cursor-pointer"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
