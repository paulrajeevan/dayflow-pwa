import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { apiFetch, setUnauthorizedHandler } from '../services/api';
import type { AuthStatus, AuthUser } from '../types';

interface AuthContextValue {
  loading: boolean;
  initialized: boolean;
  authenticated: boolean;
  passkeyCount: number;
  user: AuthUser | null;
  refreshStatus: () => Promise<void>;
  registerPasskey: (params?: { displayName?: string; passkeyName?: string }) => Promise<void>;
  loginWithPasskey: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<AuthStatus>({
    initialized: false,
    authenticated: false,
    passkeyCount: 0,
    user: null,
  });

  const refreshStatus = useCallback(async () => {
    try {
      const next = await apiFetch<AuthStatus>('/api/auth/status');
      setStatus(next);
    } catch {
      // Keep current state if offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setStatus((prev) => ({ ...prev, authenticated: false, user: null }));
    });
    void refreshStatus();
  }, [refreshStatus]);

  const registerPasskey = useCallback(
    async (params?: { displayName?: string; passkeyName?: string }) => {
      const optRes = await apiFetch<{
        challengeId: string;
        options: PublicKeyCredentialCreationOptionsJSON;
        displayName: string;
        passkeyName: string;
      }>('/api/auth/register/options', {
        method: 'POST',
        body: JSON.stringify(params || {}),
      });

      const attestation = await startRegistration({ optionsJSON: optRes.options });

      const verifyRes = await apiFetch<{ verified: boolean; user: AuthUser }>(
        '/api/auth/register/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: optRes.challengeId,
            response: attestation,
            displayName: optRes.displayName,
            passkeyName: optRes.passkeyName,
          }),
        }
      );

      if (verifyRes.verified) {
        await refreshStatus();
      }
    },
    [refreshStatus]
  );

  const loginWithPasskey = useCallback(async () => {
    const optRes = await apiFetch<{
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    }>('/api/auth/login/options', {
      method: 'POST',
    });

    const assertion = await startAuthentication({ optionsJSON: optRes.options });

    const verifyRes = await apiFetch<{ verified: boolean; user: AuthUser }>(
      '/api/auth/login/verify',
      {
        method: 'POST',
        body: JSON.stringify({
          challengeId: optRes.challengeId,
          response: assertion,
        }),
      }
    );

    if (verifyRes.verified) {
      await refreshStatus();
    }
  }, [refreshStatus]);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      await refreshStatus();
    }
  }, [refreshStatus]);

  return (
    <AuthContext.Provider
      value={{
        loading,
        initialized: status.initialized,
        authenticated: status.authenticated,
        passkeyCount: status.passkeyCount,
        user: status.user,
        refreshStatus,
        registerPasskey,
        loginWithPasskey,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
