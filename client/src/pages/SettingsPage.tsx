import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  Save,
  Trash2,
  Unlink,
} from 'lucide-react';
import { apiFetch, formatShortDate } from '../services/api';
import { useAuth } from '../context/AuthContext';
import type { AppSettings, NormalizationRule, PasskeyInfo } from '../types';

export function SettingsPage() {
  const [searchParams] = useSearchParams();
  const { registerPasskey, logout } = useAuth();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [journalFolderId, setJournalFolderId] = useState('');
  const [budgetSheetId, setBudgetSheetId] = useState('');
  const [profileContext, setProfileContext] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-2.5-flash');
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [normalizations, setNormalizations] = useState<NormalizationRule[]>([]);
  const [newRuleFrom, setNewRuleFrom] = useState('');
  const [newRuleTo, setNewRuleTo] = useState('');
  const [newPasskeyName, setNewPasskeyName] = useState('');

  const loadAll = async () => {
    setLoading(true);
    try {
      const [s, p] = await Promise.all([
        apiFetch<AppSettings>('/api/settings'),
        apiFetch<{ passkeys: PasskeyInfo[] }>('/api/auth/passkeys'),
      ]);
      setSettings(s);
      setPasskeys(p.passkeys);
      setJournalFolderId(s.journalFolderId);
      setBudgetSheetId(s.budgetSheetId);
      setProfileContext(s.profileContext);
      setGeminiModel(s.geminiModel);
      setNormalizations(s.normalizations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
    const googleParam = searchParams.get('google');
    if (googleParam === 'connected') setNotice('Google account connected successfully!');
    else if (googleParam === 'error')
      setError(searchParams.get('message') || 'Google OAuth failed.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveSettings = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<AppSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          journalFolderId: journalFolderId.trim(),
          budgetSheetId: budgetSheetId.trim(),
          profileContext: profileContext.trim(),
          geminiModel: geminiModel.trim(),
          geminiApiKey: geminiApiKey.trim() || undefined,
          normalizations,
        }),
      });
      setSettings(updated);
      setGeminiApiKey('');
      setNotice('Settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleConnectGoogle = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ url: string }>('/api/google/connect');
      window.location.href = res.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start Google sign-in.');
    }
  };

  const handleDisconnectGoogle = async () => {
    if (!confirm('Disconnect your Google account?')) return;
    await apiFetch('/api/google/disconnect', { method: 'POST' });
    void loadAll();
  };

  const handleAddPasskey = async () => {
    setError(null);
    setNotice(null);
    try {
      await registerPasskey({
        passkeyName: newPasskeyName.trim() || `Device (${new Date().toLocaleDateString()})`,
      });
      setNewPasskeyName('');
      setNotice('New passkey registered!');
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add passkey.');
    }
  };

  const handleDeletePasskey = async (id: string) => {
    if (!confirm('Remove this passkey?')) return;
    setError(null);
    try {
      await apiFetch(`/api/auth/passkeys/${id}`, { method: 'DELETE' });
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove passkey.');
    }
  };

  const addNormRule = () => {
    if (!newRuleFrom.trim() || !newRuleTo.trim()) return;
    setNormalizations((prev) => [...prev, { from: newRuleFrom.trim(), to: newRuleTo.trim() }]);
    setNewRuleFrom('');
    setNewRuleTo('');
  };

  if (loading && !settings) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin" /> Loading settings...
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-sm text-emerald-700 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* Passkeys */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-base flex items-center gap-2">
              <Fingerprint className="w-4 h-4 text-indigo-500" />
              Passkeys (WebAuthn)
            </h3>
            <p className="text-xs text-slate-500">Add your phone or hardware key as a backup passkey.</p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="text-xs font-medium text-rose-600 hover:underline cursor-pointer"
          >
            Lock Hub
          </button>
        </div>

        <div className="space-y-2">
          {passkeys.map((pk) => (
            <div
              key={pk.id}
              className="flex items-center justify-between p-3 rounded-xl border border-slate-100 dark:border-slate-800"
            >
              <div>
                <div className="text-sm font-medium">{pk.name}</div>
                <div className="text-[11px] text-slate-500">
                  Added {formatShortDate(pk.createdAt)}
                  {pk.lastUsedAt ? ` · Last used ${formatShortDate(pk.lastUsedAt)}` : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={passkeys.length <= 1}
                onClick={() => void handleDeletePasskey(pk.id)}
                className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                title={passkeys.length <= 1 ? 'Cannot delete your only passkey' : 'Delete passkey'}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={newPasskeyName}
            onChange={(e) => setNewPasskeyName(e.target.value)}
            placeholder="New device label (e.g. Android Phone)"
            className="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
          />
          <button
            type="button"
            onClick={() => void handleAddPasskey()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            Add Passkey
          </button>
        </div>
      </section>

      {/* Google Account Connection */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-base flex items-center gap-2">
              <Link2 className="w-4 h-4 text-emerald-500" />
              Google Account (Docs, Drive &amp; Sheets)
            </h3>
            <p className="text-xs text-slate-500">
              {settings?.google.connected
                ? `Connected as ${settings.google.email || 'Google user'}`
                : 'Not connected yet — connect once to sync Docs and Sheets live.'}
            </p>
          </div>
          {settings?.google.connected ? (
            <button
              type="button"
              onClick={() => void handleDisconnectGoogle()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:hover:bg-rose-500/10 cursor-pointer"
            >
              <Unlink className="w-4 h-4" /> Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectGoogle()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
            >
              <Link2 className="w-4 h-4" /> Connect Google
            </button>
          )}
        </div>

        {!settings?.google.oauthConfigured && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200 space-y-1">
            <p className="font-medium">OAuth credentials needed in <code>.env</code>:</p>
            <p>
              Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in your project root <code>.env</code>, and register redirect URI:{' '}
              <code>{settings?.google.redirectUri}</code>
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 pt-2">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-500">Daily Journal Drive Folder ID</label>
              <a
                href={`https://drive.google.com/drive/folders/${journalFolderId}`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-indigo-500 inline-flex items-center gap-1 hover:underline"
              >
                Open <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <input
              type="text"
              value={journalFolderId}
              onChange={(e) => setJournalFolderId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-500">Budget Tracker Google Sheet ID</label>
              <a
                href={`https://docs.google.com/spreadsheets/d/${budgetSheetId}/edit`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-indigo-500 inline-flex items-center gap-1 hover:underline"
              >
                Open <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <input
              type="text"
              value={budgetSheetId}
              onChange={(e) => setBudgetSheetId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"
            />
          </div>
        </div>
      </section>

      {/* Gemini AI & Personalization */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-5 space-y-4">
        <h3 className="font-semibold text-base">Gemini AI &amp; Personal Context</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Model</label>
            <input
              type="text"
              value={geminiModel}
              onChange={(e) => setGeminiModel(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">
              API Key ({settings?.geminiConfigured ? `configured via ${settings.geminiKeySource}` : 'not set'})
            </label>
            <input
              type="password"
              value={geminiApiKey}
              onChange={(e) => setGeminiApiKey(e.target.value)}
              placeholder={settings?.geminiConfigured ? '•••••••• (leave blank to keep)' : 'AIza...'}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">
            Personal Context Profile (used by Daily Finalise &amp; Rapid Teach)
          </label>
          <textarea
            value={profileContext}
            onChange={(e) => setProfileContext(e.target.value)}
            rows={3}
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
          />
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-500">
            Text Normalizations (applied automatically when logging notes)
          </label>
          {normalizations.map((r, idx) => (
            <div key={idx} className="flex items-center gap-2 text-xs">
              <span className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 flex-1">{r.from}</span>
              <span className="text-slate-400">→</span>
              <span className="px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 flex-1">{r.to}</span>
              <button
                type="button"
                onClick={() => setNormalizations((prev) => prev.filter((_, i) => i !== idx))}
                className="p-1 text-slate-400 hover:text-rose-500 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <div className="flex gap-2">
            <input
              type="text"
              value={newRuleFrom}
              onChange={(e) => setNewRuleFrom(e.target.value)}
              placeholder="From (e.g. STEM club)"
              className="flex-1 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <input
              type="text"
              value={newRuleTo}
              onChange={(e) => setNewRuleTo(e.target.value)}
              placeholder="To (e.g. STEAM club)"
              className="flex-1 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <button
              type="button"
              onClick={addNormRule}
              className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> Add
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <a
            href="/api/settings/export"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-4 h-4" /> Export JSON Backup
          </a>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveSettings()}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Settings
          </button>
        </div>
      </section>
    </div>
  );
}
