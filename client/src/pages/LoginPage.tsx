import { useState } from 'react';
import { BookOpen, Fingerprint, KeyRound, ShieldCheck, Loader2, AlertCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const { initialized, registerPasskey, loginWithPasskey } = useAuth();
  const [displayName, setDisplayName] = useState('Paul');
  const [passkeyName, setPasskeyName] = useState('My Laptop / Windows Hello');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const supportsWebAuthn =
    typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined';

  const handleAction = async (mode: 'register' | 'login') => {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'register') {
        await registerPasskey({
          displayName: displayName.trim() || 'DayFlow Owner',
          passkeyName: passkeyName.trim() || 'Primary Device',
        });
      } else {
        await loginWithPasskey();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Passkey operation failed.';
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-slate-100">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-900/80 backdrop-blur-xl shadow-2xl p-8">
        <div className="flex flex-col items-center text-center mb-8">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-indigo-500 to-sky-500 flex items-center justify-center shadow-lg shadow-indigo-500/30 mb-4">
            <BookOpen className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">DayFlow Hub</h1>
          <p className="text-sm text-slate-400 mt-1.5 max-w-xs">
            Your private, passkey-protected hub for Daily Journal Docs, Keep Notes, Budget Tracker, and Rapid Teach.
          </p>
        </div>

        {!supportsWebAuthn && (
          <div className="mb-5 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Passkeys require a modern browser on <code>localhost</code> or <code>HTTPS</code>.
            </span>
          </div>
        )}

        {error && (
          <div className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {!initialized ? (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-xs text-indigo-200 flex items-center gap-2.5">
              <ShieldCheck className="w-4 h-4 shrink-0 text-indigo-400" />
              <span>First-time setup: register your device Passkey to lock your hub.</span>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Your Name</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Paul"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800/80 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Device Label
              </label>
              <input
                type="text"
                value={passkeyName}
                onChange={(e) => setPasskeyName(e.target.value)}
                placeholder="My Laptop / Windows Hello"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800/80 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <button
              type="button"
              disabled={busy || !supportsWebAuthn}
              onClick={() => void handleAction('register')}
              className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-lg shadow-indigo-600/25 cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <KeyRound className="w-4 h-4" />
              )}
              <span>Create Passkey & Unlock</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <button
              type="button"
              disabled={busy || !supportsWebAuthn}
              onClick={() => void handleAction('login')}
              className="w-full py-3.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 font-semibold text-sm flex items-center justify-center gap-2.5 transition-colors shadow-lg shadow-indigo-600/30 cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Fingerprint className="w-5 h-5" />
              )}
              <span>Sign in with Passkey</span>
            </button>

            <p className="text-center text-xs text-slate-500">
              Uses Windows Hello, Touch ID, Face ID, Android fingerprint, or a hardware security key.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
