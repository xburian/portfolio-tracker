import { create } from 'zustand';
import { Account, AutoTagRule, BrokerId, Cluster, CurrencyCode, Holding, PortfolioSummary, PositionLot, Profile, ValuationDetail, ClosedPosition, ClosedPositionsSummary } from '@/types/portfolio';
import { db, isDbAuthWriteAllowed } from '@/lib/db';
import { brokerRegistry } from '@/lib/parsers/registry';
import { FileSnapshot } from '@/types/broker';
import { NlpClusterService } from '@/lib/services/nlpClusterService';
import { MarketPriceService } from '@/lib/services/marketPriceService';
import { CurrencyService } from '@/lib/services/currencyService';
import { StorageCompactionService, CompactionReport } from '@/lib/services/storageCompactionService';
import { DividendTransaction, MonthlyDividendAggregate, HoldingDividendSummary, AnnualDividendAggregate } from '@/types/dividend';
import { DividendService } from '@/lib/services/dividendService';
import { CurrencyDecompositionService } from '@/lib/services/currencyDecompositionService';
import { HoldingDailyChange, CurrencyAttributionBreakdown } from '@/types/attribution';
import { ServerSyncService } from '@/lib/services/serverSyncService';
import { LocalDiskStorageService } from '@/lib/services/localDiskStorageService';
import { TestDataService } from '@/lib/services/testDataService';
import { apiFetch } from '@/lib/services/apiClient';
import { ACTIVE_PROFILE_KEY, useAuthStore } from '@/lib/stores/useAuthStore';
import { useBudgetStore } from '@/lib/stores/useBudgetStore';

export function getDefaultProfileId(profiles: Profile[]): string {
  return profiles.find((p) => p.isDefault)?.id || profiles[0]?.id || '';
}

interface PortfolioState {
  // Profiles
  profiles: Profile[];
  activeProfileId: string; // profile ID or 'consolidated'

  // Data for active profile
  accounts: Account[];
  holdings: Holding[];
  lots: PositionLot[];
  clusters: Cluster[];
  rules: AutoTagRule[];
  dividends: DividendTransaction[];
  closedPositions: ClosedPosition[];
  
  selectedAccountFilter: string | null;
  selectedClusterFilter: string | null;
  searchQuery: string;
  
  isLoading: boolean;
  isRefreshingPrices: boolean;
  lastPriceRefreshAt: string | null;

  // Profile Actions
  switchProfile: (profileId: string) => Promise<void>;
  createProfile: (name: string, avatarColor?: string) => Promise<string>;
  deleteProfile: (profileId: string) => Promise<void>;

  // Data Actions
  initFromDb: (seedUser?: { id: string; name: string; profileId: string }) => Promise<void>;
  resetStore: () => void;
  importSnapshot: (snapshot: FileSnapshot, profileId?: string) => Promise<{ accountName: string; holdingsCount: number }>;
  importFile: (file: File) => Promise<{ accountName: string; holdingsCount: number }>;
  importFilesBatch: (files: File[]) => Promise<Array<{ accountName: string; holdingsCount: number }>>;
  importRawText: (text: string, fileName?: string) => Promise<{ accountName: string; holdingsCount: number }>;
  loadSampleFiles: () => Promise<Array<{ accountName: string; holdingsCount: number }>>;
  resetAndReloadSampleFiles: () => Promise<Array<{ accountName: string; holdingsCount: number }>>;
  loadTestData: () => Promise<{ holdingsCount: number; accountsCount: number }>;
  compactDatabase: () => Promise<CompactionReport>;
  refreshLivePrices: () => Promise<void>;
  moveHoldingToCluster: (holdingId: string, clusterId: string) => Promise<void>;
  saveAutoRule: (pattern: string, clusterId: string, clusterName: string) => Promise<void>;
  updateHoldingTags: (holdingId: string, tags: string[]) => Promise<void>;
  clearAllData: () => Promise<void>;

  // Cash & Account Management
  updateAccountCash: (accountId: string, cashBalances: Record<CurrencyCode, number>) => Promise<void>;
  addCashAccount: (name: string, balances: Record<CurrencyCode, number>, brokerId?: BrokerId) => Promise<string>;
  deleteAccount: (accountId: string) => Promise<void>;

  setAccountFilter: (accId: string | null) => void;
  setClusterFilter: (clusterId: string | null) => void;
  setSearchQuery: (query: string) => void;

  // Computed Selectors
  getValuations: (displayCurrency: CurrencyCode, includeCash?: boolean) => ValuationDetail[];
  getSummary: (displayCurrency: CurrencyCode) => PortfolioSummary;
  getDividends: () => DividendTransaction[];
  getDividendsByMonth: () => MonthlyDividendAggregate[];
  getDividendsByYear: () => AnnualDividendAggregate[];
  getAvailableDividendYears: () => string[];
  getDividendsByHolding: () => HoldingDividendSummary[];
  getDividendSummary: () => { totalNetCZK: number; totalGrossCZK: number; totalTaxCZK: number; avgMonthlyNetCZK: number; effectiveTaxRate: number; count: number };
  getHoldingDailyChanges: () => HoldingDailyChange[];
  getCurrencyAttribution: () => CurrencyAttributionBreakdown[];
  getClosedPositions: () => ClosedPosition[];
  getClosedPositionsSummary: (displayCurrency: CurrencyCode) => ClosedPositionsSummary;
}

export const usePortfolioStore = create<PortfolioState>((set, get) => ({
  profiles: [],
  activeProfileId: '',

  accounts: [],
  holdings: [],
  lots: [],
  clusters: [],
  rules: [],
  dividends: [],
  closedPositions: [],

  selectedAccountFilter: null,
  selectedClusterFilter: null,
  searchQuery: '',

  isLoading: true,
  isRefreshingPrices: false,
  lastPriceRefreshAt: null,

  resetStore: () => {
    set({
      profiles: [],
      activeProfileId: '',
      accounts: [],
      holdings: [],
      lots: [],
      clusters: [],
      rules: [],
      dividends: [],
      closedPositions: [],
      selectedAccountFilter: null,
      selectedClusterFilter: null,
      searchQuery: '',
      isLoading: false,
      isRefreshingPrices: false,
      lastPriceRefreshAt: null,
    });
  },

  initFromDb: async (seedUser) => {
    if (!isDbAuthWriteAllowed()) {
      set({ isLoading: false });
      return;
    }

    set({ isLoading: true });
    try {
      let didMutate = false;
      let profiles = await db.profiles.toArray();
      if (profiles.length === 0) {
        const defaultProfile: Profile = {
          id: seedUser?.profileId || `profile_${Date.now()}`,
          name: seedUser?.name ? `${seedUser.name} – Portfolio` : 'Hlavní portfolio',
          avatarColor: '#6366F1',
          isDefault: true,
          createdAt: new Date().toISOString(),
        };
        await db.profiles.add(defaultProfile);
        profiles = [defaultProfile];
        didMutate = true;
      }

      const fallbackId = getDefaultProfileId(profiles);
      const savedProfileId =
        typeof localStorage !== 'undefined' ? localStorage.getItem(ACTIVE_PROFILE_KEY) : null;
      const activeId =
        savedProfileId &&
        (savedProfileId === 'consolidated' || profiles.some((p) => p.id === savedProfileId))
          ? savedProfileId
          : fallbackId;

      // Deduplicate orphaned records where account was deleted
      const allAccounts = await db.accounts.toArray();
      const validAccountIds = new Set(allAccounts.map((a) => a.id));
      const [allHoldings, allLots, allDividends, allClosed, allCash] = await Promise.all([
        db.holdings.toArray(),
        db.lots.toArray(),
        db.dividends.toArray(),
        db.closedPositions.toArray(),
        db.cashLedger.toArray(),
      ]);

      const orphanedHoldings = allHoldings.filter((h) => !validAccountIds.has(h.accountId));
      const orphanedLots = allLots.filter((l) => !validAccountIds.has(l.accountId));
      const orphanedDivs = allDividends.filter((d) => !validAccountIds.has(d.accountId));
      const orphanedClosed = allClosed.filter((c) => !validAccountIds.has(c.accountId));
      const orphanedCash = allCash.filter((c) => !validAccountIds.has(c.accountId));

      if (orphanedHoldings.length > 0) {
        await db.holdings.bulkDelete(orphanedHoldings.map((h) => h.id));
        didMutate = true;
      }
      if (orphanedLots.length > 0) {
        await db.lots.bulkDelete(orphanedLots.map((l) => l.id));
        didMutate = true;
      }
      if (orphanedDivs.length > 0) {
        await db.dividends.bulkDelete(orphanedDivs.map((d) => d.id));
        didMutate = true;
      }
      if (orphanedClosed.length > 0) {
        await db.closedPositions.bulkDelete(orphanedClosed.map((c) => c.id));
        didMutate = true;
      }
      if (orphanedCash.length > 0) {
        await db.cashLedger.bulkDelete(orphanedCash.map((c) => c.id));
        didMutate = true;
      }

      set({ profiles, activeProfileId: activeId });
      await get().switchProfile(activeId);

      if (didMutate) {
        ServerSyncService.pushToBackend().catch(console.warn);
      }
    } catch (e) {
      console.error('Failed to init from DB', e);
      set({ isLoading: false });
    }
  },

  switchProfile: async (profileId: string) => {
    if (!isDbAuthWriteAllowed()) return;

    set({ isLoading: true, activeProfileId: profileId, selectedAccountFilter: null });
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    }

    try {
      const defaultId = getDefaultProfileId(get().profiles);
      let [accs, hlds, lts, cls, rls, divs, cps] = await Promise.all([
        db.accounts.toArray(),
        db.holdings.toArray(),
        db.lots.toArray(),
        db.clusters.toArray(),
        db.rules.toArray(),
        db.dividends.toArray(),
        db.closedPositions.toArray(),
      ]);

      if (profileId !== 'consolidated') {
        accs = accs.filter((a) => (a.profileId || defaultId) === profileId);
        hlds = hlds.filter((h) => (h.profileId || defaultId) === profileId);
        lts = lts.filter((l) => (l.profileId || defaultId) === profileId);
        cls = cls.filter((c) => (c.profileId || defaultId) === profileId || !c.profileId);
        rls = rls.filter((r) => (r.profileId || defaultId) === profileId || !r.profileId);
        divs = divs.filter((d) => (d.profileId || defaultId) === profileId);
        cps = cps.filter((c) => (c.profileId || defaultId) === profileId);
      }

      const recalculatedDivs = divs.map((d) => {
        const rate = CurrencyService.getRate(d.currency, 'CZK');
        return {
          ...d,
          fxRateToCZK: rate,
          grossAmountCZK: Math.round(d.grossAmount * rate * 100) / 100,
          withholdingTaxCZK: Math.round(d.withholdingTax * rate * 100) / 100,
          netAmountCZK: Math.round(d.netAmount * rate * 100) / 100,
        };
      });

      set({
        accounts: accs,
        holdings: hlds,
        lots: lts,
        clusters: cls,
        rules: rls,
        dividends: recalculatedDivs,
        closedPositions: cps,
        isLoading: false,
      });

      // Keep budget store synchronized with the newly active profile
      useBudgetStore.getState().initBudget(profileId).catch(console.warn);

      if (hlds.length > 0) {
        get().refreshLivePrices().catch(console.error);
      }
    } catch (e) {
      console.error('Failed to switch profile', e);
      set({ isLoading: false });
    }
  },

  createProfile: async (name: string, avatarColor = '#10B981') => {
    const newProfile: Profile = {
      id: `profile_${Date.now()}`,
      name,
      avatarColor,
      isDefault: false,
      createdAt: new Date().toISOString(),
    };

    await db.profiles.add(newProfile);
    const profiles = await db.profiles.toArray();
    set({ profiles });
    await get().switchProfile(newProfile.id);
    ServerSyncService.pushToBackend().catch(console.warn);
    return newProfile.id;
  },

  deleteProfile: async (profileId: string) => {
    const { profiles } = get();
    const target = profiles.find((p) => p.id === profileId);
    if (!target || target.isDefault || profileId === 'consolidated') return;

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
        db.salaryConfigs,
        db.expenseCategories,
        db.closedPositions,
      ],
      async () => {
        await db.accounts.where('profileId').equals(profileId).delete();
        await db.holdings.where('profileId').equals(profileId).delete();
        await db.lots.where('profileId').equals(profileId).delete();
        await db.clusters.where('profileId').equals(profileId).delete();
        await db.rules.where('profileId').equals(profileId).delete();
        await db.cashLedger.where('profileId').equals(profileId).delete();
        await db.dividends.where('profileId').equals(profileId).delete();
        await db.salaryConfigs.delete(profileId);
        await db.expenseCategories.where('profileId').equals(profileId).delete();
        await db.closedPositions.where('profileId').equals(profileId).delete();
        await db.profiles.delete(profileId);
      }
    );

    const remainingProfiles = await db.profiles.toArray();
    set({ profiles: remainingProfiles });
    await get().switchProfile(getDefaultProfileId(remainingProfiles));
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  compactDatabase: async () => {
    const report = await StorageCompactionService.compactDatabase();
    await get().switchProfile(get().activeProfileId);
    ServerSyncService.pushToBackend().catch(console.warn);
    return report;
  },

  importSnapshot: async (snapshot: FileSnapshot, profileId?: string) => {
    const { activeProfileId, profiles } = get();
    const fallbackId = getDefaultProfileId(profiles);
    const targetProfileId =
      profileId || (activeProfileId === 'consolidated' ? fallbackId : activeProfileId);

    const result = await brokerRegistry.detectAndParse(snapshot);
    const accountId = `${targetProfileId}:${result.account.brokerId.toLowerCase()}-${result.account.accountNumber}`;

    const account: Account = {
      id: accountId,
      profileId: targetProfileId,
      brokerId: result.account.brokerId,
      accountNumber: result.account.accountNumber,
      name: result.account.accountName,
      baseCurrency: result.account.baseCurrency,
      cashBalances: result.account.cashBalances,
      lastImportAt: new Date().toISOString(),
    };

    const existingHoldingsForAcc = await db.holdings.where('accountId').equals(accountId).toArray();
    const lockedByHoldingId = new Map(
      existingHoldingsForAcc.filter((h) => h.manualClusterLocked).map((h) => [h.id, h])
    );

    // Purge any existing records for this account to guarantee no duplicate accumulations
    await Promise.all([
      db.lots.where('accountId').equals(accountId).delete(),
      db.holdings.where('accountId').equals(accountId).delete(),
      db.closedPositions.where('accountId').equals(accountId).delete(),
      db.dividends.where('accountId').equals(accountId).delete(),
      db.cashLedger.where('accountId').equals(accountId).delete(),
    ]);

    const legacyAccountId = `${result.account.brokerId.toLowerCase()}-${result.account.accountNumber}`;
    if (legacyAccountId !== accountId) {
      await Promise.all([
        db.lots.where('accountId').equals(legacyAccountId).delete(),
        db.holdings.where('accountId').equals(legacyAccountId).delete(),
        db.closedPositions.where('accountId').equals(legacyAccountId).delete(),
        db.dividends.where('accountId').equals(legacyAccountId).delete(),
        db.cashLedger.where('accountId').equals(legacyAccountId).delete(),
        db.accounts.delete(legacyAccountId),
      ]);
    }

    await db.accounts.put(account);

    const isinByRawTicker = new Map<string, string | undefined>(
      result.holdings.map((h) => [h.rawTicker, h.isin])
    );

    // Save lots with consistent ISIN-aware holdingId
    const newLots: PositionLot[] = result.lots.map((l) => ({
      id: `${accountId}-${l.ticketId}`,
      profileId: targetProfileId,
      accountId,
      holdingId: `${accountId}:${MarketPriceService.normalizeTicker(
        l.holdingRawTicker,
        isinByRawTicker.get(l.holdingRawTicker)
      )}`,
      ticketId: l.ticketId,
      type: l.type,
      quantity: l.quantity,
      openPrice: l.openPrice,
      openDateUtc: l.openDateUtc,
      instrumentCurrency: l.instrumentCurrency,
      reportedCurrentPrice: l.reportedCurrentPrice,
      reportedNetProfit: l.reportedNetProfit,
    }));

    await db.lots.bulkPut(newLots);

    // Aggregate holdings from lots
    const existingRules = await db.rules.toArray();
    const newHoldings: Holding[] = [];

    for (const h of result.holdings) {
      const normTicker = MarketPriceService.normalizeTicker(h.rawTicker, h.isin);
      const holdingId = `${accountId}:${normTicker}`;
      const holdingLots = newLots.filter(l => l.holdingId === holdingId);
      
      const totalQuantity = holdingLots.reduce((acc, l) => acc + l.quantity, 0);
      const totalCost = holdingLots.reduce((acc, l) => acc + l.quantity * l.openPrice, 0);
      const avgPrice = totalQuantity > 0 ? totalCost / totalQuantity : 0;

      const classification = NlpClusterService.classifyHolding(
        { rawTicker: h.rawTicker, name: h.name, isin: h.isin },
        existingRules
      );

      const lockedPrev = lockedByHoldingId.get(holdingId);
      const holding: Holding = {
        id: holdingId,
        profileId: targetProfileId,
        accountId,
        brokerId: result.account.brokerId,
        rawTicker: h.rawTicker,
        normalizedTicker: normTicker,
        name: h.name,
        isin: h.isin,
        assetClass: h.assetClass,
        instrumentCurrency: h.instrumentCurrency,
        totalQuantity,
        averageOpenPrice: avgPrice,
        currentPrice: h.reportedCurrentPrice || avgPrice,
        lastPriceUpdate: new Date().toISOString(),
        clusterId: lockedPrev?.clusterId || classification.clusterId,
        manualClusterLocked: lockedPrev?.manualClusterLocked,
        tags: lockedPrev ? lockedPrev.tags : classification.tags,
        benchmark: lockedPrev?.benchmark || classification.benchmark,
      };

      newHoldings.push(holding);
    }

    await db.holdings.bulkPut(newHoldings);

    // Save cash ledger if present
    if (result.cashOperations && result.cashOperations.length > 0) {
      const ops = result.cashOperations.map(op => ({ ...op, profileId: targetProfileId, accountId }));
      await db.cashLedger.bulkPut(ops);
    }

    // Save dividends if present
    if (result.dividends && result.dividends.length > 0) {
      const divs = result.dividends.map(div => {
        const fxRate = CurrencyService.getRate(div.currency, 'CZK');
        return {
          ...div,
          profileId: targetProfileId,
          accountId,
          fxRateToCZK: fxRate,
          grossAmountCZK: Math.round(div.grossAmount * fxRate * 100) / 100,
          withholdingTaxCZK: Math.round(div.withholdingTax * fxRate * 100) / 100,
          netAmountCZK: Math.round(div.netAmount * fxRate * 100) / 100,
        };
      });
      await db.dividends.bulkPut(divs);
    }

    // Save closed positions if present
    if (result.closedPositions && result.closedPositions.length > 0) {
      const closed = result.closedPositions.map(cp => ({
        ...cp,
        profileId: targetProfileId,
        accountId,
      }));
      await db.closedPositions.bulkPut(closed);
    }

    // Run auto-clustering strictly within targetProfileId (preserving manual locks)
    const profileHoldings = await db.holdings.where('profileId').equals(targetProfileId).toArray();
    const clusterResult = await NlpClusterService.autoClusterHoldings(profileHoldings, targetProfileId);
    await db.holdings.bulkPut(clusterResult.updatedHoldings);

    // Run storage compaction automatically after import
    await StorageCompactionService.compactDatabase().catch(console.warn);

    // Refresh state
    await get().switchProfile(activeProfileId);

    // Push to backend Redis storage
    ServerSyncService.pushToBackend().catch(console.warn);

    return {
      accountName: account.name,
      holdingsCount: newHoldings.length,
    };
  },

  importFile: async (file: File) => {
    const arrayBuffer = await file.arrayBuffer();
    const snapshot: FileSnapshot = {
      fileName: file.name,
      fileExtension: `.${file.name.split('.').pop() || ''}`,
      sizeBytes: file.size,
      data: arrayBuffer,
    };
    return await get().importSnapshot(snapshot);
  },

  importRawText: async (text: string, fileName = 'vypis.csv') => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    const snapshot: FileSnapshot = {
      fileName,
      fileExtension: `.${fileName.split('.').pop() || 'csv'}`,
      sizeBytes: bytes.byteLength,
      data: bytes.buffer,
    };
    return await get().importSnapshot(snapshot);
  },

  loadSampleFiles: async () => {
    const { activeProfileId, profiles } = get();
    const targetProfileId =
      activeProfileId === 'consolidated' ? getDefaultProfileId(profiles) : activeProfileId;

    // Fetch sample files BEFORE mutating Dexie so missing sample_data never wipes existing data
    const res = await apiFetch('/api/sample-files');
    if (!res.ok) throw new Error('Nepodařilo se kontaktovat server pro načtení výpisů.');
    const json = await res.json();
    if (json.available === false || !Array.isArray(json.files) || json.files.length === 0) {
      throw new Error('Demo soubory nejsou na tomto serveru k dispozici.');
    }

    await Promise.all([
      db.accounts.where('profileId').equals(targetProfileId).delete(),
      db.holdings.where('profileId').equals(targetProfileId).delete(),
      db.lots.where('profileId').equals(targetProfileId).delete(),
      db.cashLedger.where('profileId').equals(targetProfileId).delete(),
      db.dividends.where('profileId').equals(targetProfileId).delete(),
      db.closedPositions.where('profileId').equals(targetProfileId).delete(),
    ]);

    const results: Array<{ accountName: string; holdingsCount: number }> = [];

    for (const f of json.files) {
      const binaryStr = atob(f.base64);
      const len = binaryStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const snapshot: FileSnapshot = {
        fileName: f.name,
        fileExtension: `.${f.name.split('.').pop() || ''}`,
        sizeBytes: f.size,
        data: bytes.buffer,
      };
      try {
        const r = await get().importSnapshot(snapshot, targetProfileId);
        results.push(r);
      } catch (e) {
        console.error('Failed to import sample file:', f.name, e);
      }
    }
    await get().initFromDb();
    await get().refreshLivePrices();
    return results;
  },

  loadTestData: async () => {
    const targetProfileId = get().activeProfileId || getDefaultProfileId(get().profiles);
    const data = TestDataService.generateTestPortfolio(targetProfileId);

    await Promise.all([
      db.accounts.where('profileId').equals(targetProfileId).delete(),
      db.holdings.where('profileId').equals(targetProfileId).delete(),
      db.lots.where('profileId').equals(targetProfileId).delete(),
      db.cashLedger.where('profileId').equals(targetProfileId).delete(),
      db.clusters.where('profileId').equals(targetProfileId).delete(),
      db.dividends.where('profileId').equals(targetProfileId).delete(),
      db.closedPositions.where('profileId').equals(targetProfileId).delete(),
    ]);

    await Promise.all([
      db.accounts.bulkPut(data.accounts),
      db.clusters.bulkPut(data.clusters),
      db.holdings.bulkPut(data.holdings),
      db.lots.bulkPut(data.lots),
      db.closedPositions.bulkPut(data.closedPositions),
      db.dividends.bulkPut(data.dividends),
      db.cashLedger.bulkPut(data.cashLedger),
    ]);

    await get().initFromDb();
    get().refreshLivePrices().catch(() => {});
    ServerSyncService.pushToBackend().catch(() => {});

    return {
      holdingsCount: data.holdings.length,
      accountsCount: data.accounts.length,
    };
  },

  resetAndReloadSampleFiles: async () => {
    const targetProfileId = getDefaultProfileId(get().profiles);

    // 1. Fetch sample statements FIRST before clearing any local/remote data
    const res = await apiFetch('/api/sample-files');
    if (!res.ok) throw new Error('Nepodařilo se kontaktovat server pro načtení výpisů.');
    const json = await res.json();
    if (json.available === false || !Array.isArray(json.files) || json.files.length === 0) {
      throw new Error('Demo soubory nejsou na tomto serveru k dispozici.');
    }

    // 2. Clear portfolio tables safely now that sample files are verified present
    await Promise.all([
      db.accounts.clear(),
      db.holdings.clear(),
      db.lots.clear(),
      db.cashLedger.clear(),
      db.clusters.clear(),
      db.dividends.clear(),
      db.closedPositions.clear(),
    ]);

    const results: Array<{ accountName: string; holdingsCount: number }> = [];

    // 3. Import each snapshot into the default profile cleanly
    for (const f of json.files) {
      const binaryStr = atob(f.base64);
      const len = binaryStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const snapshot: FileSnapshot = {
        fileName: f.name,
        fileExtension: `.${f.name.split('.').pop() || ''}`,
        sizeBytes: f.size,
        data: bytes.buffer,
      };
      try {
        const r = await get().importSnapshot(snapshot, targetProfileId);
        results.push(r);
      } catch (e) {
        console.error('Failed to import sample file:', f.name, e);
      }
    }

    await get().initFromDb();
    await get().refreshLivePrices();
    return results;
  },

  importFilesBatch: async (files: File[]) => {
    const results: Array<{ accountName: string; holdingsCount: number }> = [];
    for (const file of files) {
      try {
        const res = await get().importFile(file);
        results.push(res);
      } catch (e: any) {
        console.error(`Failed to import file ${file.name}:`, e);
        throw e;
      }
    }
    const { accounts, holdings, lots, closedPositions, dividends, activeProfileId } = get();
    const allCash = await db.cashLedger.toArray().catch(() => []);
    const cashLedger = activeProfileId
      ? allCash.filter((c) => !c.profileId || c.profileId === activeProfileId)
      : allCash;
    LocalDiskStorageService.autoSyncIfEnabled({
      accounts,
      holdings,
      lots,
      closedPositions,
      dividends,
      cashLedger,
    }).catch(() => {});
    return results;
  },

  refreshLivePrices: async () => {
    const { holdings, isRefreshingPrices, activeProfileId } = get();
    const authBefore = useAuthStore.getState();
    if (holdings.length === 0 || isRefreshingPrices || !authBefore.isAuthenticated) return;

    const epochBefore = authBefore.authSessionEpoch;
    const profileBefore = activeProfileId;
    set({ isRefreshingPrices: true });

    try {
      const symbols = holdings.map((h) => h.normalizedTicker);
      const quotes = await MarketPriceService.fetchQuotes(symbols);

      const authAfter = useAuthStore.getState();
      if (
        !authAfter.isAuthenticated ||
        authAfter.authSessionEpoch !== epochBefore ||
        get().activeProfileId !== profileBefore
      ) {
        set({ isRefreshingPrices: false });
        return;
      }

      const updatedHoldings = holdings.map((h) => {
        const q = quotes[h.normalizedTicker];
        if (q && q.price > 0) {
          return {
            ...h,
            currentPrice: q.price,
            previousClosePrice: q.previousClose || q.price,
            lastPriceUpdate: new Date().toISOString(),
          };
        }
        return h;
      });

      await db.holdings.bulkPut(updatedHoldings);
      set({
        holdings: updatedHoldings,
        isRefreshingPrices: false,
        lastPriceRefreshAt: new Date().toLocaleTimeString(),
      });
      ServerSyncService.pushToBackend().catch(console.warn);
    } catch (e) {
      console.error('Failed to refresh quotes:', e);
      set({ isRefreshingPrices: false });
    }
  },

  moveHoldingToCluster: async (holdingId: string, clusterId: string) => {
    const { holdings, clusters } = get();
    const holding = holdings.find((h) => h.id === holdingId);
    const targetCluster = clusters.find((c) => c.id === clusterId);
    if (!holding) return;

    const updated: Holding = {
      ...holding,
      clusterId,
      manualClusterLocked: true,
      tags: targetCluster ? Array.from(new Set([...holding.tags, targetCluster.name])) : holding.tags,
      benchmark: targetCluster ? targetCluster.name : holding.benchmark,
    };

    await db.holdings.put(updated);
    set({
      holdings: holdings.map((h) => (h.id === holdingId ? updated : h)),
    });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  saveAutoRule: async (pattern: string, clusterId: string, clusterName: string) => {
    const { activeProfileId, profiles } = get();
    const targetProfileId =
      activeProfileId === 'consolidated' ? getDefaultProfileId(profiles) : activeProfileId;
    const newRule: AutoTagRule = {
      id: `rule-${Date.now()}`,
      profileId: targetProfileId,
      name: `Auto ${clusterName} for ${pattern}`,
      matchType: 'TOKEN_KEYWORD',
      pattern,
      assignedClusterId: clusterId,
      assignedClusterName: clusterName,
      assignedTags: [clusterName],
      assignedBenchmark: clusterName,
      weight: 80,
      createdAt: new Date().toISOString(),
    };

    await db.rules.put(newRule);
    const rules = await db.rules.toArray();
    set({ rules });

    // Re-run clustering within target profile
    const profileHoldings = await db.holdings.where('profileId').equals(targetProfileId).toArray();
    const clusterResult = await NlpClusterService.autoClusterHoldings(profileHoldings, targetProfileId);
    await db.holdings.bulkPut(clusterResult.updatedHoldings);
    await get().switchProfile(activeProfileId);
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  updateHoldingTags: async (holdingId: string, tags: string[]) => {
    const { holdings } = get();
    const holding = holdings.find((h) => h.id === holdingId);
    if (!holding) return;

    const updated = { ...holding, tags };
    await db.holdings.put(updated);
    set({
      holdings: holdings.map((h) => (h.id === holdingId ? updated : h)),
    });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  clearAllData: async () => {
    const { activeProfileId } = get();
    if (activeProfileId === 'consolidated') {
      await Promise.all([
        db.accounts.clear(),
        db.holdings.clear(),
        db.lots.clear(),
        db.clusters.clear(),
        db.rules.clear(),
        db.cashLedger.clear(),
        db.dividends.clear(),
        db.closedPositions.clear(),
      ]);
    } else {
      await Promise.all([
        db.accounts.where('profileId').equals(activeProfileId).delete(),
        db.holdings.where('profileId').equals(activeProfileId).delete(),
        db.lots.where('profileId').equals(activeProfileId).delete(),
        db.clusters.where('profileId').equals(activeProfileId).delete(),
        db.rules.where('profileId').equals(activeProfileId).delete(),
        db.cashLedger.where('profileId').equals(activeProfileId).delete(),
        db.dividends.where('profileId').equals(activeProfileId).delete(),
        db.closedPositions.where('profileId').equals(activeProfileId).delete(),
      ]);
    }

    await get().switchProfile(activeProfileId);
    ServerSyncService.pushToBackend(true).catch(console.warn);
  },

  updateAccountCash: async (accountId: string, cashBalances: Record<CurrencyCode, number>) => {
    const { accounts } = get();
    const account = accounts.find((a) => a.id === accountId);
    if (!account) return;

    const updated: Account = {
      ...account,
      cashBalances,
      lastImportAt: new Date().toISOString(),
    };

    await db.accounts.put(updated);
    set({
      accounts: accounts.map((a) => (a.id === accountId ? updated : a)),
    });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  addCashAccount: async (
    name: string,
    balances: Record<CurrencyCode, number>,
    brokerId: BrokerId = 'BANK'
  ) => {
    const { activeProfileId, accounts, profiles } = get();
    const targetProfileId =
      activeProfileId === 'consolidated' ? getDefaultProfileId(profiles) : activeProfileId;
    const accountId = `${targetProfileId}:${brokerId.toLowerCase()}-${Date.now()}`;

    let baseCurrency: CurrencyCode = 'CZK';
    for (const [c, amt] of Object.entries(balances)) {
      if (amt && amt > 0) {
        baseCurrency = c as CurrencyCode;
        break;
      }
    }

    const cashBalances: Record<CurrencyCode, number> = {
      CZK: balances.CZK || 0,
      EUR: balances.EUR || 0,
      USD: balances.USD || 0,
      GBP: balances.GBP || 0,
    };

    const newAccount: Account = {
      id: accountId,
      profileId: targetProfileId,
      brokerId,
      accountNumber: `CASH-${Date.now().toString().slice(-6)}`,
      name: name.trim() || 'Hotovostní účet',
      baseCurrency,
      cashBalances,
      lastImportAt: new Date().toISOString(),
    };

    await db.accounts.put(newAccount);
    set({
      accounts: [...accounts, newAccount],
    });
    ServerSyncService.pushToBackend().catch(console.warn);
    return accountId;
  },

  deleteAccount: async (accountId: string) => {
    const { accounts, holdings, lots, dividends, closedPositions } = get();
    await Promise.all([
      db.accounts.delete(accountId),
      db.holdings.where('accountId').equals(accountId).delete(),
      db.lots.where('accountId').equals(accountId).delete(),
      db.cashLedger.where('accountId').equals(accountId).delete(),
      db.dividends.where('accountId').equals(accountId).delete(),
      db.closedPositions.where('accountId').equals(accountId).delete(),
    ]);

    set({
      accounts: accounts.filter((a) => a.id !== accountId),
      holdings: holdings.filter((h) => h.accountId !== accountId),
      lots: lots.filter((l) => l.accountId !== accountId),
      dividends: dividends.filter((d) => d.accountId !== accountId),
      closedPositions: closedPositions.filter((c) => c.accountId !== accountId),
      selectedAccountFilter:
        get().selectedAccountFilter === accountId ? null : get().selectedAccountFilter,
    });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  setAccountFilter: (accId) => set({ selectedAccountFilter: accId }),
  setClusterFilter: (clusterId) => set({ selectedClusterFilter: clusterId }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),

  // Selectors
  getValuations: (displayCurrency: CurrencyCode, includeCash: boolean = true) => {
    const { holdings, lots, accounts, selectedAccountFilter, selectedClusterFilter, searchQuery } = get();

    // Helper for diacritic-free & lowercase search
    const normalize = (str?: string) =>
      (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const q = normalize(searchQuery);

    // 1. Filter holdings
    let filtered = holdings;
    if (selectedAccountFilter) {
      filtered = filtered.filter(h => h.accountId === selectedAccountFilter);
    }
    if (selectedClusterFilter) {
      filtered = filtered.filter(
        h => h.clusterId === selectedClusterFilter ||
             h.benchmark === selectedClusterFilter ||
             h.tags.some(t => t.toLowerCase() === selectedClusterFilter.toLowerCase())
      );
    }
    if (q) {
      filtered = filtered.filter(h =>
        normalize(h.name).includes(q) ||
        normalize(h.rawTicker).includes(q) ||
        normalize(h.normalizedTicker).includes(q) ||
        (h.isin && normalize(h.isin).includes(q)) ||
        normalize(h.brokerId).includes(q) ||
        normalize(h.instrumentCurrency).includes(q) ||
        normalize(h.assetClass).includes(q) ||
        h.tags.some(t => normalize(t).includes(q))
      );
    }

    // Convert each securities holding to ValuationDetail
    const rawValuations: ValuationDetail[] = filtered.map(holding => {
      const holdingLots = lots.filter(l => l.holdingId === holding.id);
      const quantity = holding.totalQuantity;
      const currentPriceNative = holding.currentPrice;
      const costPriceNative = holding.averageOpenPrice;

      const marketValueNative = quantity * currentPriceNative;
      const costBasisNative = quantity * costPriceNative;
      const unrealizedProfitNative = marketValueNative - costBasisNative;
      const unrealizedProfitPercent = costBasisNative > 0 
        ? (unrealizedProfitNative / costBasisNative) * 100 
        : 0;

      const fxRate = CurrencyService.getRate(holding.instrumentCurrency, displayCurrency);
      const currentPriceTarget = currentPriceNative * fxRate;
      const marketValueTarget = marketValueNative * fxRate;

      // Calculate cost basis in target currency
      let costBasisTarget = 0;
      if (holdingLots.length > 0) {
        costBasisTarget = holdingLots.reduce((acc, lot) => {
          const lotCostNative = lot.quantity * lot.openPrice;
          const lotFx = CurrencyService.getRate(lot.instrumentCurrency, displayCurrency);
          return acc + (lotCostNative * lotFx);
        }, 0);
      } else {
        costBasisTarget = costBasisNative * fxRate;
      }

      const unrealizedProfitTarget = marketValueTarget - costBasisTarget;

      // Pure asset gain at historical FX vs FX gain
      const pureAssetGainTarget = (currentPriceNative - costPriceNative) * quantity * fxRate;
      const fxGainTarget = unrealizedProfitTarget - pureAssetGainTarget;

      return {
        holding,
        quantity,
        instrumentCurrency: holding.instrumentCurrency,
        currentPriceNative,
        costBasisNative,
        marketValueNative,
        unrealizedProfitNative,
        unrealizedProfitPercent,

        targetCurrency: displayCurrency,
        exchangeRateNativeToTarget: fxRate,
        currentPriceTarget,
        costBasisTarget,
        marketValueTarget,
        unrealizedProfitTarget,
        pureAssetGainTarget,
        fxGainTarget,
        weightInPortfolio: 0,
      };
    });

    // 2. Synthesize cash holdings from accounts if includeCash is true
    const cashValuations: ValuationDetail[] = [];
    if (includeCash) {
      let relevantAccounts = accounts;
      if (selectedAccountFilter) {
        relevantAccounts = accounts.filter(a => a.id === selectedAccountFilter);
      }

      for (const acc of relevantAccounts) {
        for (const [currStr, amt] of Object.entries(acc.cashBalances || {})) {
          const curr = currStr as CurrencyCode;
          if (amt && amt > 0.0001) {
            // Apply cluster filter for cash: only keep if cluster is 'cash' or matches 'hotovost' or no cluster filter
            if (
              selectedClusterFilter &&
              selectedClusterFilter !== 'cash' &&
              selectedClusterFilter.toLowerCase() !== 'hotovost'
            ) {
              continue;
            }

            const cashName = `Hotovost – ${acc.name} (${curr})`;

            // Apply search filter for cash
            if (q) {
              const matchesSearch =
                normalize(cashName).includes(q) ||
                normalize(curr).includes(q) ||
                normalize(acc.name).includes(q) ||
                normalize(acc.brokerId).includes(q) ||
                q.includes('hotov') ||
                q.includes('cash');
              if (!matchesSearch) continue;
            }

            const fxRate = CurrencyService.getRate(curr, displayCurrency);
            const valueTarget = amt * fxRate;

            const cashHolding: Holding = {
              id: `${acc.id}:cash:${curr}`,
              profileId: acc.profileId,
              accountId: acc.id,
              brokerId: acc.brokerId,
              rawTicker: curr,
              normalizedTicker: `CASH-${curr}`,
              name: cashName,
              assetClass: 'CASH',
              instrumentCurrency: curr,
              totalQuantity: amt,
              averageOpenPrice: 1,
              currentPrice: 1,
              lastPriceUpdate: acc.lastImportAt || new Date().toISOString(),
              clusterId: 'cash',
              tags: ['Hotovost', curr, acc.name],
              benchmark: 'Hotovost',
            };

            cashValuations.push({
              holding: cashHolding,
              quantity: amt,
              instrumentCurrency: curr,
              currentPriceNative: 1,
              costBasisNative: amt,
              marketValueNative: amt,
              unrealizedProfitNative: 0,
              unrealizedProfitPercent: 0,
              targetCurrency: displayCurrency,
              exchangeRateNativeToTarget: fxRate,
              currentPriceTarget: fxRate,
              costBasisTarget: valueTarget,
              marketValueTarget: valueTarget,
              unrealizedProfitTarget: 0,
              pureAssetGainTarget: 0,
              fxGainTarget: 0,
              weightInPortfolio: 0,
            });
          }
        }
      }
    }

    const allValuations = [...rawValuations, ...cashValuations];

    // Calculate portfolio weights across total portfolio (securities + cash)
    const totalMarketValue = allValuations.reduce((acc, v) => acc + v.marketValueTarget, 0);
    return allValuations.map(v => ({
      ...v,
      weightInPortfolio: totalMarketValue > 0 ? (v.marketValueTarget / totalMarketValue) * 100 : 0,
    }));
  },

  getSummary: (displayCurrency: CurrencyCode) => {
    const allValuations = get().getValuations(displayCurrency, true);
    const securitiesValuations = allValuations.filter(v => v.holding.assetClass !== 'CASH');
    const cashValuations = allValuations.filter(v => v.holding.assetClass === 'CASH');

    const { accounts, selectedAccountFilter } = get();
    let relevantAccounts = accounts;
    if (selectedAccountFilter) {
      relevantAccounts = accounts.filter(a => a.id === selectedAccountFilter);
    }

    const totalSecuritiesValue = securitiesValuations.reduce((acc, v) => acc + v.marketValueTarget, 0);
    const totalCashValue = cashValuations.reduce((acc, v) => acc + v.marketValueTarget, 0);
    const totalNav = totalSecuritiesValue + totalCashValue;
    const totalMarketValue = totalNav;

    const securitiesCostBasis = securitiesValuations.reduce((acc, v) => acc + v.costBasisTarget, 0);
    const totalCostBasis = securitiesCostBasis + totalCashValue; // Total invested capital

    const totalUnrealizedProfit = securitiesValuations.reduce((acc, v) => acc + v.unrealizedProfitTarget, 0);
    const pureAssetGain = securitiesValuations.reduce((acc, v) => acc + v.pureAssetGainTarget, 0);
    const fxGain = securitiesValuations.reduce((acc, v) => acc + v.fxGainTarget, 0);

    const totalUnrealizedProfitPercent = securitiesCostBasis > 0 
      ? (totalUnrealizedProfit / securitiesCostBasis) * 100 
      : 0;

    // Herfindahl-Hirschman Index and Concentration
    const sortedValuations = [...allValuations].sort((a, b) => b.marketValueTarget - a.marketValueTarget);
    let hhi = 0;
    if (totalMarketValue > 0) {
      for (const v of allValuations) {
        const share = v.marketValueTarget / totalMarketValue;
        hhi += share * share;
      }
    }
    const effectiveHoldingsCount = hhi > 0 ? 1 / hhi : 0;
    const top1Concentration = totalMarketValue > 0 && sortedValuations.length > 0
      ? (sortedValuations[0].marketValueTarget / totalMarketValue) * 100
      : 0;
    const top5Concentration = totalMarketValue > 0
      ? (sortedValuations.slice(0, 5).reduce((sum, v) => sum + v.marketValueTarget, 0) / totalMarketValue) * 100
      : 0;

    return {
      displayCurrency,
      totalMarketValue,
      totalSecuritiesValue,
      totalCashValue,
      totalNav,
      totalCostBasis,
      totalUnrealizedProfit,
      totalUnrealizedProfitPercent,
      pureAssetGain,
      fxGain,
      hhi,
      effectiveHoldingsCount,
      top1Concentration,
      top5Concentration,
      holdingsCount: allValuations.length,
      accountsCount: relevantAccounts.length,
    };
  },

  getDividends: () => {
    return get().dividends;
  },

  getDividendsByMonth: () => {
    return DividendService.aggregateByMonth(get().dividends);
  },

  getDividendsByYear: () => {
    return DividendService.aggregateByYear(get().dividends);
  },

  getAvailableDividendYears: () => {
    return DividendService.getAvailableYears(get().dividends);
  },

  getDividendsByHolding: () => {
    return DividendService.aggregateByHolding(get().dividends, get().holdings, get().lots);
  },

  getDividendSummary: () => {
    return DividendService.calculateOverallSummary(get().dividends);
  },

  getHoldingDailyChanges: () => {
    const { holdings } = get();
    const ratesToCZK = CurrencyService.getRatesToCZK();
    return CurrencyDecompositionService.calculateHoldingDailyChanges(holdings, ratesToCZK);
  },

  getCurrencyAttribution: () => {
    const { holdings, lots } = get();
    const ratesToCZK = CurrencyService.getRatesToCZK();
    return CurrencyDecompositionService.calculateCurrencyAttribution(holdings, lots, ratesToCZK);
  },

  getClosedPositions: () => {
    const { closedPositions, selectedAccountFilter, searchQuery } = get();
    let filtered = closedPositions;
    if (selectedAccountFilter) {
      filtered = filtered.filter(p => p.accountId === selectedAccountFilter);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(p => 
        p.normalizedTicker.toLowerCase().includes(q) ||
        p.rawTicker.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q)
      );
    }
    return filtered;
  },

  getClosedPositionsSummary: (displayCurrency: CurrencyCode): ClosedPositionsSummary => {
    const positions = get().getClosedPositions();
    if (positions.length === 0) {
      return {
        totalTradesCount: 0,
        winningTradesCount: 0,
        losingTradesCount: 0,
        winRatePercent: 0,
        profitFactor: 0,
        totalRealizedProfitTarget: 0,
        totalGrossProfitTarget: 0,
        totalGrossLossTarget: 0,
        totalCommissionPaidTarget: 0,
        avgWinningTradeTarget: 0,
        avgLosingTradeTarget: 0,
        largestWinTarget: null,
        largestLossTarget: null,
        avgHoldingPeriodDays: 0,
        taxExemptTradesCount: 0,
        taxableTradesCount: 0,
        totalTaxSavedTarget: 0,
      };
    }

    let winningCount = 0;
    let losingCount = 0;
    let totalGrossProfitTarget = 0;
    let totalGrossLossTarget = 0;
    let totalRealizedProfitTarget = 0;
    let totalCommissionPaidTarget = 0;
    let totalHoldingDays = 0;
    let taxExemptTradesCount = 0;
    let taxableTradesCount = 0;
    let totalTaxSavedTarget = 0;

    let largestWinTarget: ClosedPosition | null = null;
    let largestLossTarget: ClosedPosition | null = null;

    for (const p of positions) {
      const profitDisplay = CurrencyService.convert(p.profitNative, p.instrumentCurrency, displayCurrency);
      const commDisplay = CurrencyService.convert(p.commissionNative, p.instrumentCurrency, displayCurrency);
      
      totalRealizedProfitTarget += profitDisplay;
      totalCommissionPaidTarget += commDisplay;
      totalHoldingDays += p.holdingPeriodDays || 0;

      if (profitDisplay > 0) {
        winningCount++;
        totalGrossProfitTarget += profitDisplay;
        if (!largestWinTarget || profitDisplay > CurrencyService.convert(largestWinTarget.profitNative, largestWinTarget.instrumentCurrency, displayCurrency)) {
          largestWinTarget = p;
        }
      } else if (profitDisplay < 0) {
        losingCount++;
        totalGrossLossTarget += Math.abs(profitDisplay);
        if (!largestLossTarget || profitDisplay < CurrencyService.convert(largestLossTarget.profitNative, largestLossTarget.instrumentCurrency, displayCurrency)) {
          largestLossTarget = p;
        }
      }

      if (p.isTimeTestExempt) {
        taxExemptTradesCount++;
        if (profitDisplay > 0) {
          totalTaxSavedTarget += profitDisplay * 0.15;
        }
      } else {
        taxableTradesCount++;
      }
    }

    const totalTradesCount = positions.length;
    const winRatePercent = totalTradesCount > 0 ? (winningCount / totalTradesCount) * 100 : 0;
    const profitFactor = totalGrossLossTarget > 0 ? totalGrossProfitTarget / totalGrossLossTarget : (totalGrossProfitTarget > 0 ? 999 : 0);
    const avgWinningTradeTarget = winningCount > 0 ? totalGrossProfitTarget / winningCount : 0;
    const avgLosingTradeTarget = losingCount > 0 ? totalGrossLossTarget / losingCount : 0;
    const avgHoldingPeriodDays = totalTradesCount > 0 ? Math.round(totalHoldingDays / totalTradesCount) : 0;

    return {
      totalTradesCount,
      winningTradesCount: winningCount,
      losingTradesCount: losingCount,
      winRatePercent,
      profitFactor,
      totalRealizedProfitTarget,
      totalGrossProfitTarget,
      totalGrossLossTarget,
      totalCommissionPaidTarget,
      avgWinningTradeTarget,
      avgLosingTradeTarget,
      largestWinTarget,
      largestLossTarget,
      avgHoldingPeriodDays,
      taxExemptTradesCount,
      taxableTradesCount,
      totalTaxSavedTarget,
    };
  },
}));
