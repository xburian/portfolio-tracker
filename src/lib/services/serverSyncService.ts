import { db } from '@/lib/db';
import { apiFetch } from '@/lib/services/apiClient';
import { useAuthStore, ACTIVE_PROFILE_KEY } from '@/lib/stores/useAuthStore';
import { useCurrencyStore } from '@/lib/stores/useCurrencyStore';

export interface StorageSyncCounts {
  profiles: number;
  accounts: number;
  holdings: number;
  lots: number;
  clusters: number;
  rules: number;
  cashLedger: number;
  dividends: number;
  closedPositions: number;
  salaryConfigs: number;
  expenseCategories: number;
  recommendations: number;
}

export interface StorageSyncResponse {
  success: boolean;
  userId: string;
  syncedAt?: string;
  revision?: number;
  counts?: Partial<StorageSyncCounts>;
}

export interface StorageInspectResponse {
  storage: {
    type: 'memory' | 'redis' | 'upstash';
    connected: boolean;
    namespace?: string;
  };
  totalKeys: number;
  authKeysCount: number;
  portfolioKeysCount: number;
  entityBreakdown: Record<string, number>;
  keys: string[];
}

export type PullBackendResult =
  | { status: 'restored'; syncedAt: string | null }
  | { status: 'empty' }
  | { status: 'error'; error: string };

export class ServerSyncService {
  private static debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private static isSyncing = false;
  private static dirty = false;
  private static lastSyncedAt: string | null = null;
  private static lastKnownRevision: number | null = null;
  private static activeController: AbortController | null = null;
  private static pendingResolvers: Array<(res: StorageSyncResponse | null) => void> = [];

  public static getLastSyncedAt(): string | null {
    return this.lastSyncedAt;
  }

  public static resetSyncMeta(): void {
    this.lastSyncedAt = null;
    this.lastKnownRevision = null;
  }

  public static getLastKnownRevision(): number | null {
    return this.lastKnownRevision;
  }

  public static async checkAndPullIfRemoteNewer(): Promise<boolean> {
    const authState = useAuthStore.getState();
    if (!authState.isAuthenticated || authState.syncBlocked || this.isSyncing) {
      return false;
    }
    try {
      const res = await apiFetch('/api/sync/status', { method: 'GET' });
      if (!res.ok) return false;
      const status = (await res.json()) as { revision?: number };
      if (
        typeof status.revision === 'number' &&
        (this.lastKnownRevision === null || status.revision > this.lastKnownRevision)
      ) {
        const pullRes = await this.pullFromBackend();
        return pullRes.status === 'restored';
      }
      return false;
    } catch {
      return false;
    }
  }

  public static cancelPendingPush(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.dirty = false;
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
    const resolvers = this.pendingResolvers.splice(0);
    for (const resolve of resolvers) {
      resolve(null);
    }
  }

  public static resetForTests(): void {
    this.cancelPendingPush();
    this.isSyncing = false;
    this.lastSyncedAt = null;
  }

  public static async pushToBackend(immediate = false): Promise<StorageSyncResponse | null> {
    const authState = useAuthStore.getState();
    if (!authState.isAuthenticated || authState.syncBlocked) {
      return null;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (!immediate) {
      return new Promise((resolve) => {
        this.pendingResolvers.push(resolve);
        this.debounceTimer = setTimeout(async () => {
          this.debounceTimer = null;
          const res = await this.executePush();
          const resolvers = this.pendingResolvers.splice(0);
          for (const r of resolvers) r(res);
        }, 300);
      });
    }

    const res = await this.executePush();
    const resolvers = this.pendingResolvers.splice(0);
    for (const r of resolvers) r(res);
    return res;
  }

  private static async executePush(): Promise<StorageSyncResponse | null> {
    const authState = useAuthStore.getState();
    if (!authState.isAuthenticated || !authState.user || authState.syncBlocked) {
      return null;
    }

    if (this.isSyncing) {
      this.dirty = true;
      return null;
    }

    this.isSyncing = true;
    this.dirty = false;
    const epochAtStart = authState.authSessionEpoch;
    const userIdAtStart = authState.user.id;
    const controller = new AbortController();
    this.activeController = controller;

    authState.setSyncState('syncing', null);

    try {
      const [
        profiles,
        accounts,
        holdings,
        lots,
        clusters,
        rules,
        cashLedger,
        dividends,
        closedPositions,
        salaryConfigs,
        expenseCategories,
        recommendations,
      ] = await Promise.all([
        db.profiles.toArray(),
        db.accounts.toArray(),
        db.holdings.toArray(),
        db.lots.toArray(),
        db.clusters.toArray(),
        db.rules.toArray(),
        db.cashLedger.toArray(),
        db.dividends.toArray(),
        db.closedPositions.toArray(),
        db.salaryConfigs.toArray(),
        db.expenseCategories.toArray(),
        db.recommendations.toArray(),
      ]);

      // Verify session has not changed during Dexie read
      const currentAuth = useAuthStore.getState();
      if (
        !currentAuth.isAuthenticated ||
        currentAuth.authSessionEpoch !== epochAtStart ||
        currentAuth.user?.id !== userIdAtStart ||
        currentAuth.syncBlocked
      ) {
        return null;
      }

      const activeProfileId =
        typeof localStorage !== 'undefined' ? localStorage.getItem(ACTIVE_PROFILE_KEY) : null;
      const displayCurrency = useCurrencyStore.getState().displayCurrency;

      const payload = {
        data: {
          profiles,
          accounts,
          holdings,
          lots,
          clusters,
          rules,
          cashLedger,
          dividends,
          closedPositions,
          salaryConfigs,
          expenseCategories,
          recommendations,
        },
        preferences: {
          displayCurrency,
          activeProfileId,
        },
        ...(this.lastKnownRevision !== null ? { expectedRevision: this.lastKnownRevision } : {}),
      };

      const res = await apiFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(payload),
      });

      const afterAuth = useAuthStore.getState();
      if (
        !afterAuth.isAuthenticated ||
        afterAuth.authSessionEpoch !== epochAtStart ||
        afterAuth.user?.id !== userIdAtStart
      ) {
        return null;
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const msg = errBody.error || `HTTP ${res.status}`;
        afterAuth.setSyncState('error', msg);
        return null;
      }

      const result: StorageSyncResponse = await res.json();
      this.lastSyncedAt = result.syncedAt || new Date().toISOString();
      if (typeof result.revision === 'number') {
        this.lastKnownRevision = result.revision;
      }
      afterAuth.setSyncState('synced', null);
      afterAuth.fetchStorageStatus().catch(() => {});
      return result;
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        const afterAuth = useAuthStore.getState();
        if (afterAuth.isAuthenticated && afterAuth.authSessionEpoch === epochAtStart) {
          afterAuth.setSyncState('error', err?.message || 'Chyba synchronizace s databází');
        }
      }
      return null;
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
      }
      this.isSyncing = false;

      if (this.dirty) {
        this.dirty = false;
        const stillSameAuth = useAuthStore.getState();
        if (
          stillSameAuth.isAuthenticated &&
          stillSameAuth.authSessionEpoch === epochAtStart &&
          stillSameAuth.user?.id === userIdAtStart &&
          !stillSameAuth.syncBlocked
        ) {
          await this.executePush();
        }
      }
    }
  }

  public static async pullFromBackend(): Promise<PullBackendResult> {
    const authState = useAuthStore.getState();
    if (!authState.isAuthenticated || !authState.user) {
      return { status: 'error', error: 'Nepřihlášený uživatel' };
    }

    const epochAtStart = authState.authSessionEpoch;
    const userIdAtStart = authState.user.id;

    try {
      const res = await apiFetch('/api/sync', { method: 'GET' });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        return {
          status: 'error',
          error: errBody.error || `Nepodařilo se načíst data ze serveru (HTTP ${res.status})`,
        };
      }

      const body = await res.json();
      const afterAuth = useAuthStore.getState();
      if (
        !afterAuth.isAuthenticated ||
        afterAuth.authSessionEpoch !== epochAtStart ||
        afterAuth.user?.id !== userIdAtStart
      ) {
        return { status: 'error', error: 'Relace byla změněna během načítání' };
      }

      if (!body.hasData || !body.data) {
        return { status: 'empty' };
      }

      const data = body.data;
      await db.transaction(
        'rw',
        [
          db.profiles,
          db.accounts,
          db.holdings,
          db.lots,
          db.clusters,
          db.rules,
          db.cashLedger,
          db.dividends,
          db.closedPositions,
          db.salaryConfigs,
          db.expenseCategories,
          db.recommendations,
        ],
        async () => {
          const tablePairs: Array<[any, any[] | undefined]> = [
            [db.profiles, data.profiles],
            [db.accounts, data.accounts],
            [db.holdings, data.holdings],
            [db.lots, data.lots],
            [db.clusters, data.clusters],
            [db.rules, data.rules],
            [db.cashLedger, data.cashLedger],
            [db.dividends, data.dividends],
            [db.closedPositions, data.closedPositions],
            [db.salaryConfigs, data.salaryConfigs],
            [db.expenseCategories, data.expenseCategories],
            [db.recommendations, data.recommendations],
          ];

          for (const [table, rows] of tablePairs) {
            await table.clear();
            if (Array.isArray(rows) && rows.length > 0) {
              await table.bulkAdd(rows);
            }
          }
        }
      );

      if (body.preferences) {
        if (body.preferences.displayCurrency) {
          useCurrencyStore.getState().setDisplayCurrency(body.preferences.displayCurrency, true);
        }
        if (typeof localStorage !== 'undefined') {
          if (body.preferences.activeProfileId) {
            localStorage.setItem(ACTIVE_PROFILE_KEY, body.preferences.activeProfileId);
          } else {
            localStorage.removeItem(ACTIVE_PROFILE_KEY);
          }
        }
      }

      this.lastSyncedAt = body.meta?.syncedAt || new Date().toISOString();
      if (typeof body.meta?.revision === 'number') {
        this.lastKnownRevision = body.meta.revision;
      }
      afterAuth.setSyncState('synced', null);
      return { status: 'restored', syncedAt: this.lastSyncedAt };
    } catch (err: any) {
      return {
        status: 'error',
        error: err?.message || 'Chyba spojení při načítání dat ze serveru',
      };
    }
  }

  public static async clearBackend(): Promise<boolean> {
    const authState = useAuthStore.getState();
    if (!authState.isAuthenticated || authState.syncBlocked) return false;

    try {
      const res = await apiFetch('/api/sync', { method: 'DELETE' });
      if (res.ok) {
        this.lastSyncedAt = null;
        useAuthStore.getState().setSyncState('idle', null);
        useAuthStore.getState().fetchStorageStatus().catch(() => {});
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  public static async inspectStorage(): Promise<StorageInspectResponse | null> {
    if (!useAuthStore.getState().isAuthenticated) return null;
    try {
      const res = await apiFetch('/api/storage/inspect');
      if (res.ok) {
        return (await res.json()) as StorageInspectResponse;
      }
      return null;
    } catch {
      return null;
    }
  }
}
