// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  db,
  setDbAuthWriteAllowed,
  clearAllTablesForSessionReset,
} from '../src/lib/db';
import { apiFetch } from '../src/lib/services/apiClient';
import { ServerSyncService } from '../src/lib/services/serverSyncService';
import { useAuthStore, LAST_AUTH_USER_KEY } from '../src/lib/stores/useAuthStore';
import { usePortfolioStore } from '../src/lib/stores/usePortfolioStore';
import { useBudgetStore } from '../src/lib/stores/useBudgetStore';
import { NlpClusterService } from '../src/lib/services/nlpClusterService';

async function resetClientState() {
  ServerSyncService.resetForTests();
  setDbAuthWriteAllowed(false);
  await clearAllTablesForSessionReset();
  usePortfolioStore.getState().resetStore();
  useBudgetStore.getState().resetStore();
  useAuthStore.setState({
    user: null,
    accessToken: null,
    isAuthenticated: false,
    isAuthInitialized: true,
    isSubmitting: false,
    storageStatus: null,
    sampleFilesAvailable: false,
    authSessionEpoch: 1,
    syncStatus: 'idle',
    lastSyncError: null,
    syncBlocked: false,
    error: null,
  });
  localStorage.clear();
}

describe('Client Auth Gate, Dexie DBCore Guard & ServerSyncService', () => {
  beforeEach(async () => {
    await db.open();
    await resetClientState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('blocks ALL Dexie mutations via DBCore middleware when unauthenticated', async () => {
    setDbAuthWriteAllowed(false);
    await expect(
      db.profiles.add({
        id: 'p_unauth',
        name: 'Unauthorized',
        avatarColor: '#000',
        isDefault: true,
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow('Unauthenticated write blocked');

    await expect(
      db.holdings.put({
        id: 'h_unauth',
        accountId: 'acc1',
        brokerId: 'XTB',
        rawTicker: 'AAPL',
        normalizedTicker: 'AAPL',
        name: 'Apple',
        assetClass: 'EQUITY',
        instrumentCurrency: 'USD',
        totalQuantity: 1,
        averageOpenPrice: 100,
        currentPrice: 100,
        lastPriceUpdate: new Date().toISOString(),
        tags: [],
      })
    ).rejects.toThrow('Unauthenticated write blocked');
  });

  it('apiFetch triggers single-flight refresh on concurrent 401s and retries once', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'u1@example.com',
        name: 'U1',
        role: 'user',
        profileId: 'p1',
        createdAt: new Date().toISOString(),
      },
      accessToken: 'expired-token',
      isAuthenticated: true,
      isAuthInitialized: true,
    });

    let refreshCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      expect(headers.get('X-Requested-With')).toBe('fetch');

      if (url === '/api/auth/refresh') {
        refreshCount += 1;
        return new Response(
          JSON.stringify({
            user: useAuthStore.getState().user,
            accessToken: 'fresh-token',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (headers.get('Authorization') === 'Bearer expired-token') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }

      if (headers.get('Authorization') === 'Bearer fresh-token') {
        return new Response(JSON.stringify({ ok: true, url }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: 'Unexpected' }), { status: 500 });
    });

    const [r1, r2] = await Promise.all([apiFetch('/api/fx'), apiFetch('/api/benchmarks')]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(refreshCount).toBe(1);
    expect(useAuthStore.getState().accessToken).toBe('fresh-token');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('pullFromBackend handles all 11 tables, clears stale rows on empty [], and blocks writes on error', async () => {
    setDbAuthWriteAllowed(true);
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'u1@example.com',
        name: 'U1',
        role: 'user',
        profileId: 'p1',
        createdAt: new Date().toISOString(),
      },
      accessToken: 'tok-1',
      isAuthenticated: true,
    });

    await db.holdings.put({
      id: 'stale-holding',
      profileId: 'p1',
      accountId: 'acc1',
      brokerId: 'XTB',
      rawTicker: 'OLD',
      normalizedTicker: 'OLD',
      name: 'Old',
      assetClass: 'EQUITY',
      instrumentCurrency: 'USD',
      totalQuantity: 1,
      averageOpenPrice: 10,
      currentPrice: 10,
      lastPriceUpdate: new Date().toISOString(),
      tags: [],
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          hasData: true,
          data: {
            profiles: [
              { id: 'p1', name: 'Synced', avatarColor: '#6366F1', isDefault: true, createdAt: '2026-01-01' },
            ],
            accounts: [],
            holdings: [], // Empty on server -> must clear stale-holding!
            lots: [],
            clusters: [],
            rules: [],
            cashLedger: [],
            dividends: [],
            closedPositions: [
              {
                id: 'cp-1',
                profileId: 'p1',
                accountId: 'acc1',
                brokerId: 'XTB',
                rawTicker: 'MSFT',
                normalizedTicker: 'MSFT',
                name: 'Microsoft',
                instrumentCurrency: 'USD',
                quantity: 1,
                openPrice: 100,
                closePrice: 150,
                openDateUtc: '2020-01-01T00:00:00Z',
                closeDateUtc: '2025-01-01T00:00:00Z',
                holdingPeriodDays: 1827,
                isTimeTestExempt: true,
                profitNative: 50,
                commissionNative: 0,
              },
            ],
            salaryConfigs: [],
            expenseCategories: [],
          },
          meta: { syncedAt: '2026-12-05T10:00:00Z' },
        }),
        { status: 200 }
      )
    );

    const pullRes = await ServerSyncService.pullFromBackend();
    expect(pullRes.status).toBe('restored');
    expect(await db.holdings.count()).toBe(0);
    expect(await db.closedPositions.count()).toBe(1);

    // HTTP 500 returns status: 'error'
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'DB unavailable' }), { status: 503 })
    );
    const errRes = await ServerSyncService.pullFromBackend();
    expect(errRes.status).toBe('error');
  });

  it('pushToBackend coalesces concurrent pushes and surfaces sync error on 503', async () => {
    setDbAuthWriteAllowed(true);
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'u1@example.com',
        name: 'U1',
        role: 'user',
        profileId: 'p1',
        createdAt: new Date().toISOString(),
      },
      accessToken: 'tok-1',
      isAuthenticated: true,
    });

    let resolveFirstFetch!: (res: Response) => void;
    let postCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sync' && init?.method === 'POST') {
        postCount += 1;
        if (postCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstFetch = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ error: 'Redis down' }), { status: 503 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ storage: { type: 'upstash', connected: true } }), { status: 200 }));
    });

    const p1 = ServerSyncService.pushToBackend(true);
    // Wait a tick for first fetch to enter in-flight state, then trigger 2nd push
    await new Promise((r) => setTimeout(r, 10));
    const p2 = ServerSyncService.pushToBackend(true);

    resolveFirstFetch(new Response(JSON.stringify({ success: true, syncedAt: '2026-12-05T10:00:00Z' }), { status: 200 }));
    await Promise.all([p1, p2]);

    expect(postCount).toBe(2);
    expect(useAuthStore.getState().syncStatus).toBe('error');
    expect(useAuthStore.getState().lastSyncError).toContain('Redis down');
  });

  it('wipes all Dexie tables, stores, and user localStorage on logout and aborts sample reset when unavailable', async () => {
    setDbAuthWriteAllowed(true);
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'u1@example.com',
        name: 'U1',
        role: 'user',
        profileId: 'p1',
        createdAt: new Date().toISOString(),
      },
      accessToken: 'tok-1',
      isAuthenticated: true,
    });
    localStorage.setItem(LAST_AUTH_USER_KEY, 'u1');

    await db.profiles.add({
      id: 'p1',
      name: 'My Portfolio',
      avatarColor: '#6366F1',
      isDefault: true,
      createdAt: '2026-01-01',
    });
    await db.holdings.put({
      id: 'h1',
      profileId: 'p1',
      accountId: 'acc1',
      brokerId: 'XTB',
      rawTicker: 'AAPL',
      normalizedTicker: 'AAPL',
      name: 'Apple',
      assetClass: 'EQUITY',
      instrumentCurrency: 'USD',
      totalQuantity: 1,
      averageOpenPrice: 100,
      currentPrice: 120,
      lastPriceUpdate: '2026-01-01',
      clusterId: 'custom_cluster',
      manualClusterLocked: true,
      tags: ['Custom'],
    });

    // Preserves manualClusterLocked across autoClusterHoldings
    const clustered = await NlpClusterService.autoClusterHoldings(
      await db.holdings.toArray(),
      'p1'
    );
    expect(clustered.updatedHoldings[0].clusterId).toBe('custom_cluster');

    // Empty /api/sample-files must NOT clear Dexie
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ files: [], available: false }), { status: 200 })
    );
    await expect(usePortfolioStore.getState().resetAndReloadSampleFiles()).rejects.toThrow();
    expect(await db.holdings.count()).toBe(1);

    // Budget store rejects writes in consolidated read-only mode
    await useBudgetStore.getState().initBudget('consolidated');
    expect(useBudgetStore.getState().isConsolidatedReadOnly).toBe(true);
    await useBudgetStore.getState().updateSalaryConfig({ baseMonthlyNetSalaryCZK: 99999 });
    expect(await db.salaryConfigs.get('consolidated')).toBeUndefined();

    // Logout wipes everything cleanly
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(await db.profiles.count()).toBe(0);
    expect(await db.holdings.count()).toBe(0);
    expect(localStorage.getItem(LAST_AUTH_USER_KEY)).toBeNull();
  });
});
