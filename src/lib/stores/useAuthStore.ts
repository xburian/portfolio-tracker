import { create } from 'zustand';
import { clearAllTablesForSessionReset, setDbAuthWriteAllowed } from '@/lib/db';
import { apiFetch, registerAuthBridge } from '@/lib/services/apiClient';
import { CurrencyService } from '@/lib/services/currencyService';

export type UserRole = 'admin' | 'user' | 'viewer';

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  profileId: string;
  createdAt: string;
  lastLoginAt?: string;
}

export interface StorageStatus {
  type: 'memory' | 'redis' | 'upstash';
  connected: boolean;
  namespace?: string;
  entityBreakdown?: Record<string, number>;
  portfolioKeysCount?: number;
  syncedAt?: string | null;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

export const LAST_AUTH_USER_KEY = 'pt_last_auth_user_id';
export const ACTIVE_PROFILE_KEY = 'active_profile_id';

interface AuthState {
  user: UserPublic | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isAuthInitialized: boolean;
  isSubmitting: boolean;
  storageStatus: StorageStatus | null;
  sampleFilesAvailable: boolean;
  demoLoginAvailable: boolean;
  authSessionEpoch: number;
  syncStatus: SyncStatus;
  lastSyncError: string | null;
  syncBlocked: boolean;
  error: string | null;

  initAuth: () => Promise<void>;
  checkAuthCapabilities: () => Promise<void>;
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string, name?: string) => Promise<boolean>;
  loginAsDemo: () => Promise<boolean>;
  logout: () => Promise<void>;
  forceLogoutLocal: () => Promise<void>;
  refreshTokens: () => Promise<boolean>;
  fetchStorageStatus: () => Promise<void>;
  setSyncState: (status: SyncStatus, error?: string | null) => void;
  setSyncBlocked: (blocked: boolean) => void;
  clearError: () => void;
}

let inFlightInitAuth: Promise<void> | null = null;
let inFlightRefreshTokens: Promise<boolean> | null = null;
let authChannel: BroadcastChannel | null = null;

/** Safely parses a fetch Response body as a plain JSON object without throwing on HTML/text errors. */
export async function parseAuthJsonResponse(res: Response): Promise<Record<string, any> | null> {
  try {
    const parsed = JSON.parse(await res.text());
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
    return null;
  } catch {
    return null;
  }
}

/** Resolves a user-facing auth error message, falling back cleanly when the server returns non-JSON (e.g., HTTP 500 HTML). */
export function resolveAuthErrorMessage(
  res: Response,
  data: Record<string, any> | null,
  fallbackMessage: string
): string {
  if (typeof data?.error === 'string' && data.error.trim().length > 0) {
    return data.error;
  }
  if (res.status >= 500) {
    return `Chyba serveru (HTTP ${res.status}). Zkuste to prosím znovu později.`;
  }
  return fallbackMessage;
}

async function completeAuthRequest(
  res: Response,
  fallbackError: string,
  set: (partial: Partial<AuthState> | ((state: AuthState) => Partial<AuthState>)) => void,
  get: () => AuthState
): Promise<boolean> {
  const data = await parseAuthJsonResponse(res);
  if (!res.ok) {
    set({
      error: resolveAuthErrorMessage(res, data, fallbackError),
      isSubmitting: false,
    });
    return false;
  }

  if (!data?.user || !data.accessToken) {
    set({ error: 'Server vrátil neplatnou odpověď.', isSubmitting: false });
    return false;
  }

  setDbAuthWriteAllowed(true);
  set((s) => ({
    user: data.user,
    accessToken: data.accessToken,
    isAuthenticated: true,
    isAuthInitialized: true,
    isSubmitting: false,
    syncBlocked: false,
    syncStatus: 'idle',
    lastSyncError: null,
    error: null,
    authSessionEpoch: s.authSessionEpoch + 1,
  }));

  await get().fetchStorageStatus();
  return true;
}

async function wipeClientSessionData(): Promise<void> {
  setDbAuthWriteAllowed(false);

  try {
    const { ServerSyncService } = await import('@/lib/services/serverSyncService');
    ServerSyncService.cancelPendingPush();
    ServerSyncService.resetSyncMeta();
  } catch {
    // ignore
  }

  try {
    await clearAllTablesForSessionReset();
  } catch {
    // ignore if IndexedDB not open
  }

  try {
    const { usePortfolioStore } = await import('@/lib/stores/usePortfolioStore');
    usePortfolioStore.getState().resetStore();
  } catch {
    // ignore
  }

  try {
    const { useBudgetStore } = await import('@/lib/stores/useBudgetStore');
    useBudgetStore.getState().resetStore();
  } catch {
    // ignore
  }

  CurrencyService.resetForTests();

  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(ACTIVE_PROFILE_KEY);
    localStorage.removeItem(LAST_AUTH_USER_KEY);
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  accessToken: null,
  isAuthenticated: false,
  isAuthInitialized: false,
  isSubmitting: false,
  storageStatus: null,
  sampleFilesAvailable: false,
  demoLoginAvailable: false,
  authSessionEpoch: 0,
  syncStatus: 'idle',
  lastSyncError: null,
  syncBlocked: false,
  error: null,

  clearError: () => set({ error: null }),
  setSyncState: (syncStatus, lastSyncError = null) => set({ syncStatus, lastSyncError }),
  setSyncBlocked: (syncBlocked) => set({ syncBlocked }),

  checkAuthCapabilities: async () => {
    try {
      const res = await apiFetch('/api/auth/capabilities');
      if (res.ok) {
        const data = await res.json();
        set({ demoLoginAvailable: Boolean(data.demoLoginAvailable) });
      }
    } catch {
      // ignore capabilities check failure
    }
  },

  fetchStorageStatus: async () => {
    if (!get().isAuthenticated) return;
    try {
      const res = await apiFetch('/api/auth/status');
      if (res.ok) {
        const data = await res.json();
        set({
          storageStatus: {
            ...data.storage,
            entityBreakdown: data.entityBreakdown,
            portfolioKeysCount: data.portfolioKeysCount,
            syncedAt: data.syncedAt || null,
          },
          sampleFilesAvailable: Boolean(data.sampleFilesAvailable),
        });
      }
    } catch {
      // ignore
    }
  },

  initAuth: async () => {
    if (inFlightInitAuth) return inFlightInitAuth;

    inFlightInitAuth = (async () => {
      try {
        const res = await apiFetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          setDbAuthWriteAllowed(true);
          set((s) => ({
            user: data.user,
            isAuthenticated: true,
            isAuthInitialized: true,
            syncBlocked: false,
            authSessionEpoch: s.authSessionEpoch + 1,
          }));
          await get().fetchStorageStatus();
          return;
        }

        // Not authenticated even after apiFetch's single-flight refresh attempt
        setDbAuthWriteAllowed(false);
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          isAuthInitialized: true,
          storageStatus: null,
          sampleFilesAvailable: false,
        });
      } catch {
        setDbAuthWriteAllowed(false);
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          isAuthInitialized: true,
          storageStatus: null,
          sampleFilesAvailable: false,
        });
      } finally {
        inFlightInitAuth = null;
      }
    })();

    return inFlightInitAuth;
  },

  login: async (email: string, password: string) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      return await completeAuthRequest(res, 'Přihlášení se nezdařilo', set, get);
    } catch (err: any) {
      set({
        error: err?.message || 'Chyba připojení k serveru',
        isSubmitting: false,
      });
      return false;
    }
  },

  register: async (email: string, password: string, name?: string) => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await apiFetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, name }),
      });

      return await completeAuthRequest(res, 'Registrace se nezdařila', set, get);
    } catch (err: any) {
      set({
        error: err?.message || 'Chyba připojení k serveru',
        isSubmitting: false,
      });
      return false;
    }
  },

  loginAsDemo: async () => {
    set({ isSubmitting: true, error: null });
    try {
      const res = await apiFetch('/api/auth/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      return await completeAuthRequest(res, 'Demo přihlášení se nezdařilo', set, get);
    } catch (err: any) {
      set({
        error: err?.message || 'Chyba připojení k serveru',
        isSubmitting: false,
      });
      return false;
    }
  },

  refreshTokens: async () => {
    if (inFlightRefreshTokens) return inFlightRefreshTokens;

    const epochBefore = get().authSessionEpoch;
    inFlightRefreshTokens = (async () => {
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
        });

        // If user logged out while refresh was in flight, discard zombie result
        if (get().authSessionEpoch !== epochBefore && get().isAuthInitialized && !get().isAuthenticated) {
          return false;
        }

        if (!res.ok) {
          return false;
        }

        const data = await parseAuthJsonResponse(res);
        if (!data?.user || !data.accessToken) {
          return false;
        }

        setDbAuthWriteAllowed(true);
        set({
          user: data.user,
          accessToken: data.accessToken,
          isAuthenticated: true,
          isAuthInitialized: true,
        });
        return true;
      } catch {
        return false;
      } finally {
        inFlightRefreshTokens = null;
      }
    })();

    return inFlightRefreshTokens;
  },

  forceLogoutLocal: async () => {
    set((s) => ({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isAuthInitialized: true,
      isSubmitting: false,
      storageStatus: null,
      sampleFilesAvailable: false,
      syncStatus: 'idle',
      lastSyncError: null,
      syncBlocked: false,
      error: null,
      authSessionEpoch: s.authSessionEpoch + 1,
    }));
    await wipeClientSessionData();
  },

  logout: async () => {
    set((s) => ({ authSessionEpoch: s.authSessionEpoch + 1 }));
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // always wipe local state even on network failure
    }
    await get().forceLogoutLocal();
    try {
      authChannel?.postMessage({ type: 'logout' });
    } catch {
      // ignore
    }
  },
}));

registerAuthBridge({
  getAccessToken: () => useAuthStore.getState().accessToken,
  refreshSession: () => useAuthStore.getState().refreshTokens(),
  onForceLogout: () => useAuthStore.getState().forceLogoutLocal(),
});

if (typeof BroadcastChannel !== 'undefined') {
  authChannel = new BroadcastChannel('pt-auth');
  authChannel.onmessage = (ev) => {
    if (ev?.data?.type === 'logout' && useAuthStore.getState().isAuthenticated) {
      useAuthStore.getState().forceLogoutLocal().catch(() => {});
    }
  };
}
