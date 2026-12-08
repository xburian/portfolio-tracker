import { StorageAdapter } from '../storage/storageAdapter.js';
import type {
  Account,
  AutoTagRule,
  CashLedgerTransaction,
  ClosedPosition,
  Cluster,
  Holding,
  PositionLot,
  Profile,
} from '../../src/types/portfolio.js';
import type { DividendTransaction } from '../../src/types/dividend.js';
import type { ExpenseCategory, SalaryConfig } from '../../src/types/budget.js';
import type { AnalystRecommendation } from '../../src/types/recommendation.js';

export const PORTFOLIO_COLLECTIONS = [
  'profiles',
  'accounts',
  'holdings',
  'lots',
  'clusters',
  'rules',
  'cashLedger',
  'dividends',
  'closedPositions',
  'salaryConfigs',
  'expenseCategories',
  'recommendations',
] as const;

export type PortfolioCollection = (typeof PORTFOLIO_COLLECTIONS)[number];

export interface PortfolioDataMap {
  profiles: Profile[];
  accounts: Account[];
  holdings: Holding[];
  lots: PositionLot[];
  clusters: Cluster[];
  rules: AutoTagRule[];
  cashLedger: CashLedgerTransaction[];
  dividends: DividendTransaction[];
  closedPositions: ClosedPosition[];
  salaryConfigs: SalaryConfig[];
  expenseCategories: ExpenseCategory[];
  recommendations: AnalystRecommendation[];
}

export interface PortfolioPreferences {
  displayCurrency?: 'CZK' | 'EUR' | 'USD';
  activeProfileId?: string | null;
}

export interface PortfolioMeta {
  userId: string;
  syncedAt: string;
  revision: number;
  counts: Record<string, number>;
}

export class RevisionConflictError extends Error {
  public readonly currentRevision: number;

  constructor(currentRevision: number) {
    super(`Sync conflict: server revision is ${currentRevision}`);
    this.name = 'RevisionConflictError';
    this.currentRevision = currentRevision;
  }
}

export function createEmptyPortfolioData(): PortfolioDataMap {
  return {
    profiles: [],
    accounts: [],
    holdings: [],
    lots: [],
    clusters: [],
    rules: [],
    cashLedger: [],
    dividends: [],
    closedPositions: [],
    salaryConfigs: [],
    expenseCategories: [],
    recommendations: [],
  };
}

export class PortfolioRepo {
  static async load(storage: StorageAdapter, userId: string): Promise<{
    hasData: boolean;
    data: PortfolioDataMap;
    preferences: PortfolioPreferences | null;
    meta: PortfolioMeta | null;
  }> {
    const keys = [
      ...PORTFOLIO_COLLECTIONS.map((col) => `portfolio:${userId}:${col}`),
      `portfolio:${userId}:preferences`,
      `portfolio:${userId}:meta`,
    ];
    const values = await storage.mget(keys);

    const data = createEmptyPortfolioData();
    let hasData = false;

    PORTFOLIO_COLLECTIONS.forEach((col, idx) => {
      const raw = values[idx];
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          (data[col] as unknown[]) = parsed;
          if (parsed.length > 0) hasData = true;
        }
      } catch {
        // ignore corrupted collection
      }
    });

    let preferences: PortfolioPreferences | null = null;
    const prefsRaw = values[PORTFOLIO_COLLECTIONS.length];
    if (prefsRaw) {
      try {
        preferences = JSON.parse(prefsRaw) as PortfolioPreferences;
      } catch {
        preferences = null;
      }
    }

    let meta: PortfolioMeta | null = null;
    const metaRaw = values[PORTFOLIO_COLLECTIONS.length + 1];
    if (metaRaw) {
      try {
        const parsedMeta = JSON.parse(metaRaw) as Partial<PortfolioMeta>;
        meta = {
          userId: parsedMeta.userId || userId,
          syncedAt: parsedMeta.syncedAt || new Date().toISOString(),
          revision: typeof parsedMeta.revision === 'number' ? parsedMeta.revision : 1,
          counts: parsedMeta.counts || {},
        };
      } catch {
        meta = null;
      }
    }

    return { hasData, data, preferences, meta };
  }

  static async getMeta(storage: StorageAdapter, userId: string): Promise<PortfolioMeta | null> {
    const raw = await storage.get(`portfolio:${userId}:meta`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<PortfolioMeta>;
      return {
        userId: parsed.userId || userId,
        syncedAt: parsed.syncedAt || new Date().toISOString(),
        revision: typeof parsed.revision === 'number' ? parsed.revision : 1,
        counts: parsed.counts || {},
      };
    } catch {
      return null;
    }
  }

  static async save(
    storage: StorageAdapter,
    userId: string,
    partialData: Partial<PortfolioDataMap>,
    options?: {
      preferences?: PortfolioPreferences;
      expectedRevision?: number;
      mergeExistingCounts?: boolean;
    }
  ): Promise<PortfolioMeta> {
    const existingMeta = await this.getMeta(storage, userId);
    const currentRevision = existingMeta?.revision ?? 0;

    if (
      options?.expectedRevision !== undefined &&
      options.expectedRevision !== currentRevision
    ) {
      throw new RevisionConflictError(currentRevision);
    }

    const counts: Record<string, number> = options?.mergeExistingCounts
      ? { ...(existingMeta?.counts || {}) }
      : {};
    const entries: Array<{ key: string; value: string }> = [];

    for (const col of PORTFOLIO_COLLECTIONS) {
      const val = partialData[col];
      if (val !== undefined) {
        entries.push({
          key: `portfolio:${userId}:${col}`,
          value: JSON.stringify(val),
        });
        counts[col] = val.length;
      }
    }

    if (options?.preferences !== undefined) {
      entries.push({
        key: `portfolio:${userId}:preferences`,
        value: JSON.stringify(options.preferences),
      });
    }

    const meta: PortfolioMeta = {
      userId,
      syncedAt: new Date().toISOString(),
      revision: currentRevision + 1,
      counts,
    };

    entries.push({
      key: `portfolio:${userId}:meta`,
      value: JSON.stringify(meta),
    });

    await storage.mset(entries);
    return meta;
  }
}
