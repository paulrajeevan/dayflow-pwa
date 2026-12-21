import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, formatShortDate, getTodayIso } from '../services/api';
import { getCached, setCached } from '../services/cache';
import type {
  DailyReview,
  DocsResponse,
  DriveDocDetail,
  DriveDocSummary,
  KeepNote,
} from '../types';

export function JournalDocsPage() {
  const [data, setData] = useState<DocsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Active Google Doc Editor
  const [activeDoc, setActiveDoc] = useState<DriveDocDetail | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docSaving, setDocSaving] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // New Doc Modal
  const [showNewDoc, setShowNewDoc] = useState(false);
  const [newDocTitle, setNewDocTitle] = useState(`Daily Journal - ${getTodayIso()}`);
  const [newDocContent, setNewDocContent] = useState('');

  // Finalise Drawer
  const [showFinalise, setShowFinalise] = useState(false);
  const [finaliseDate, setFinaliseDate] = useState(getTodayIso());
  const [finaliseLogs, setFinaliseLogs] = useState('');
  const [saveToDocs, setSaveToDocs] = useState(true);
  const [finalising, setFinalising] = useState(false);
  const [finaliseResult, setFinaliseResult] = useState<DailyReview | null>(null);
  const [finaliseNotice, setFinaliseNotice] = useState<string | null>(null);

  const loadDocs = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<DocsResponse>('/api/docs');
      setData(res);
      void setCached('docs', res);
    } catch (err) {
      const cached = await getCached<DocsResponse>('docs');
      if (cached) setData(cached);
      setError(err instanceof Error ? err.message : 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDocs();
  }, []);

  const openDriveDoc = async (doc: DriveDocSummary) => {
    setDocLoading(true);
    setError(null);
    setSaveNotice(null);
    try {
      const res = await apiFetch<{ doc: DriveDocDetail }>(`/api/docs/${doc.id}`);
      setActiveDoc(res.doc);
      setEditTitle(res.doc.name);
      setEditContent(res.doc.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open Google Doc.');
    } finally {
      setDocLoading(false);
    }
  };

  const handleSaveDoc = async () => {
    if (!activeDoc) return;
    setDocSaving(true);
    setSaveNotice(null);
    setError(null);
    try {
      await apiFetch(`/api/docs/${activeDoc.id}`, {
        method: 'PUT',
        body: JSON.stringify({ title: editTitle, content: editContent }),
      });
      setActiveDoc({ ...activeDoc, name: editTitle, content: editContent });
      setSaveNotice('Saved to Google Docs.');
      void loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Google Doc.');
    } finally {
      setDocSaving(false);
    }
  };

  const handleTrashDoc = async (docId: string) => {
    if (!confirm('Move this Google Doc to Trash?')) return;
    try {
      await apiFetch(`/api/docs/${docId}`, { method: 'DELETE' });
      if (activeDoc?.id === docId) setActiveDoc(null);
      void loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete document.');
    }
  };

  const handleCreateDoc = async () => {
    if (!newDocTitle.trim()) return;
    setDocSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ doc: DriveDocDetail }>('/api/docs', {
        method: 'POST',
        body: JSON.stringify({ title: newDocTitle.trim(), content: newDocContent }),
      });
      setShowNewDoc(false);
      setNewDocContent('');
      setActiveDoc(res.doc);
      setEditTitle(res.doc.name);
      setEditContent(res.doc.content);
      void loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create Google Doc.');
    } finally {
      setDocSaving(false);
    }
  };

  const prefillFromNote = async (date: string) => {
    try {
      const res = await apiFetch<{ notes: KeepNote[] }>('/api/notes');
      const matching = res.notes.find((n) => n.noteDate === date);
      if (matching) setFinaliseLogs(matching.content);
    } catch {
      // ignore
    }
  };

  const openFinaliseDrawer = () => {
    setShowFinalise(true);
    setFinaliseResult(null);
    setFinaliseNotice(null);
    void prefillFromNote(finaliseDate);
  };

  const handleRunFinalise = async () => {
    if (!finaliseLogs.trim()) {
      setError('Paste or load daily log notes before finalizing.');
      return;
    }
    setFinalising(true);
    setError(null);
    setFinaliseNotice(null);
    try {
      const res = await apiFetch<{ review: DailyReview; driveWarning?: string | null }>(
        '/api/docs/finalise',
        {
          method: 'POST',
          body: JSON.stringify({
            date: finaliseDate,
            rawLogs: finaliseLogs,
            saveToGoogleDocs: saveToDocs,
          }),
        }
      );
      setFinaliseResult(res.review);
      if (res.driveWarning) setFinaliseNotice(res.driveWarning);
      else if (res.review.driveDocUrl) setFinaliseNotice('Saved directly to your Google Drive folder!');
      void loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to finalize journal.');
    } finally {
      setFinalising(false);
    }
  };

  const downloadMarkdown = (title: string, text: string) => {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[^\w\- ]+/g, '').trim() || 'journal'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatReviewMd = (r: DailyReview) =>
    [
      `# Daily Journal Review — ${r.reviewDate}`,
      '',
      '## Date & Quick Snapshot',
      r.snapshot,
      '',
      '## Positives (What Went Well)',
      ...r.positives.map((p) => `- ${p}`),
      '',
      '## Negatives (Friction & Misses)',
      ...r.negatives.map((n) => `- ${n}`),
      '',
      '## Improvements for Tomorrow',
      ...r.improvements.map((i, idx) => `${idx + 1}. ${i}`),
    ].join('\n');

  const toggleChecklist = async (review: DailyReview, idx: number) => {
    const nextChecklist = review.checklist.map((item, i) =>
      i === idx ? { ...item, done: !item.done } : item
    );
    try {
      const res = await apiFetch<{ review: DailyReview }>(`/api/docs/reviews/${review.id}/checklist`, {
        method: 'PATCH',
        body: JSON.stringify({ checklist: nextChecklist }),
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              localReviews: prev.localReviews.map((r) => (r.id === review.id ? res.review : r)),
            }
          : prev
      );
      if (finaliseResult?.id === review.id) setFinaliseResult(res.review);
    } catch {
      // ignore
    }
  };

  const q = search.trim().toLowerCase();
  const filteredDriveDocs = (data?.driveDocs || []).filter((d) =>
    d.name.toLowerCase().includes(q)
  );
  const filteredReviews = (data?.localReviews || []).filter(
    (r) =>
      r.reviewDate.includes(q) ||
      r.snapshot.toLowerCase().includes(q) ||
      r.sourceLogs.toLowerCase().includes(q)
  );

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search journal docs or reviews..."
            className="w-full pl-10 pr-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDocs()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowNewDoc(true)}
            disabled={!data?.googleConnected}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <FilePlus2 className="w-4 h-4" />
            New Doc
          </button>
          <button
            type="button"
            onClick={openFinaliseDrawer}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer shadow-sm"
          >
            <Sparkles className="w-4 h-4" />
            Finalise Day
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      {data?.driveError && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-sm text-amber-800 dark:text-amber-200">
          Google Drive sync note: {data.driveError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left List */}
        <div className="lg:col-span-5 space-y-5">
          {/* Google Drive Docs */}
          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold">Google Drive Folder Docs</h3>
              {data?.folderId && (
                <a
                  href={`https://drive.google.com/drive/folders/${data.folderId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 inline-flex items-center gap-1 hover:underline"
                >
                  Open Drive <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            {!data?.googleConnected ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                Connect your Google account in Settings to view, read, and edit the Google Docs inside folder{' '}
                <code className="text-[11px]">{data?.folderId}</code>.
              </p>
            ) : filteredDriveDocs.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                {loading ? 'Loading Drive documents...' : 'No Google Docs found in this folder.'}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                {filteredDriveDocs.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => void openDriveDoc(doc)}
                    className={`w-full text-left flex items-center gap-3 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      activeDoc?.id === doc.id
                        ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200 dark:border-indigo-500/30'
                        : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{doc.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatShortDate(doc.modifiedTime)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Local Finalised Reviews Archive */}
          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-4">
            <h3 className="text-sm font-semibold mb-3">Finalised Reviews Archive ({filteredReviews.length})</h3>
            {filteredReviews.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
                No finalized reviews yet. Click &ldquo;Finalise Day&rdquo; to generate one.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                {filteredReviews.map((review) => (
                  <div
                    key={review.id}
                    className="p-3 rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {review.reviewDate}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {review.driveDocUrl && (
                          <a
                            href={review.driveDocUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1 text-slate-400 hover:text-indigo-500"
                            title="Open in Google Docs"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => downloadMarkdown(`Daily-Journal-${review.reviewDate}`, formatReviewMd(review))}
                          className="p-1 text-slate-400 hover:text-indigo-500 cursor-pointer"
                          title="Download Markdown"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">{review.snapshot}</p>
                    <div className="space-y-1">
                      {review.checklist.slice(0, 3).map((item, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => void toggleChecklist(review, idx)}
                          className="flex items-start gap-1.5 text-[11px] text-left cursor-pointer"
                        >
                          {item.done ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : (
                            <Circle className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                          )}
                          <span className={item.done ? 'line-through text-slate-400' : 'text-slate-600 dark:text-slate-300'}>
                            {item.text}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Reader / Editor */}
        <div className="lg:col-span-7">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 min-h-[420px] flex flex-col">
            {docLoading ? (
              <div className="flex-1 flex items-center justify-center text-slate-500 gap-2">
                <Loader2 className="w-5 h-5 animate-spin" /> Loading Google Doc...
              </div>
            ) : activeDoc ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-200/70 dark:border-slate-800">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="flex-1 min-w-[200px] font-semibold text-base bg-transparent focus:outline-none focus:ring-1 focus:ring-indigo-500 rounded-lg px-1"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadMarkdown(editTitle, editContent)}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      title="Download .md"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    <a
                      href={activeDoc.webViewLink}
                      target="_blank"
                      rel="noreferrer"
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title="Open in Google Docs"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleTrashDoc(activeDoc.id)}
                      className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                      title="Move to Trash"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={docSaving}
                      onClick={() => void handleSaveDoc()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                    >
                      {docSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      Save
                    </button>
                  </div>
                </div>
                {saveNotice && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 mb-2">{saveNotice}</p>
                )}
                <textarea
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  className="flex-1 w-full min-h-[340px] resize-none bg-transparent text-sm leading-relaxed focus:outline-none font-sans"
                  placeholder="Document content..."
                />
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center text-slate-500 dark:text-slate-400 px-6">
                <FileText className="w-10 h-10 text-slate-300 dark:text-slate-700 mb-3" />
                <p className="font-medium text-sm">Select a Google Doc to read &amp; edit</p>
                <p className="text-xs mt-1 max-w-sm">
                  Or click <strong>Finalise Day</strong> to run your 4-part end-of-day review and save it directly into your Google Drive folder.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* New Doc Modal */}
      {showNewDoc && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">Create Google Doc in Journal Folder</h3>
              <button type="button" onClick={() => setShowNewDoc(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={newDocTitle}
              onChange={(e) => setNewDocTitle(e.target.value)}
              placeholder="Document title"
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <textarea
              value={newDocContent}
              onChange={(e) => setNewDocContent(e.target.value)}
              rows={8}
              placeholder="Initial content..."
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewDoc(false)}
                className="px-4 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={docSaving}
                onClick={() => void handleCreateDoc()}
                className="px-4 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {docSaving ? 'Creating...' : 'Create Doc'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Finalise Day Modal */}
      {showFinalise && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-lg flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-indigo-500" />
                  Daily Journal Finalise
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Generates a grounded 4-part review (Snapshot, Positives, Negatives, Improvements)
                </p>
              </div>
              <button type="button" onClick={() => setShowFinalise(false)} className="p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Target Date</label>
                <input
                  type="date"
                  value={finaliseDate}
                  onChange={(e) => {
                    setFinaliseDate(e.target.value);
                    void prefillFromNote(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-sm pt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveToDocs}
                  onChange={(e) => setSaveToDocs(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Also save to Google Docs folder
              </label>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Raw Daily Logs (auto-loaded from matching note if found, or paste from Keep)
              </label>
              <textarea
                value={finaliseLogs}
                onChange={(e) => setFinaliseLogs(e.target.value)}
                rows={7}
                placeholder="9:20 AM - 9:30 AM: Did the STEAM club daily news update WhatsApp post..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowFinalise(false)}
                className="px-4 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={finalising}
                onClick={() => void handleRunFinalise()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {finalising ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {finalising ? 'Analyzing...' : 'Generate Review'}
              </button>
            </div>

            {finaliseNotice && (
              <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-xs text-indigo-700 dark:text-indigo-200">
                {finaliseNotice}
              </div>
            )}

            {finaliseResult && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4 text-sm">
                <div>
                  <h4 className="font-semibold text-xs uppercase tracking-wider text-slate-500 mb-1">
                    Date &amp; Quick Snapshot
                  </h4>
                  <p>{finaliseResult.snapshot}</p>
                </div>
                <div>
                  <h4 className="font-semibold text-xs uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
                    Positives (What Went Well)
                  </h4>
                  <ul className="list-disc pl-5 space-y-1">
                    {finaliseResult.positives.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="font-semibold text-xs uppercase tracking-wider text-rose-600 dark:text-rose-400 mb-1">
                    Negatives (Friction &amp; Misses)
                  </h4>
                  <ul className="list-disc pl-5 space-y-1">
                    {finaliseResult.negatives.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="font-semibold text-xs uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-1">
                    Improvements for Tomorrow
                  </h4>
                  <ol className="list-decimal pl-5 space-y-1">
                    {finaliseResult.improvements.map((imp, i) => (
                      <li key={i}>{imp}</li>
                    ))}
                  </ol>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
