import Dexie, { type DBCore, type EntityTable } from 'dexie';
import type {
  Profile,
  Account,
  Holding,
  PositionLot,
  Cluster,
  AutoTagRule,
  CashLedgerTransaction,
  ClosedPosition,
} from '../../types/portfolio.js';
import type { DividendTransaction } from '../../types/dividend.js';
import type { SalaryConfig, ExpenseCategory } from '../../types/budget.js';
import type { AnalystRecommendation } from '../../types/recommendation.js';

export interface StoredExchangeRate {
  pair: string;
  rate: number;
  timestamp: number;
}

let authWriteAllowed = false;
let internalWipeDepth = 0;

export function setDbAuthWriteAllowed(allowed: boolean): void {
  authWriteAllowed = allowed;
}

export function isDbAuthWriteAllowed(): boolean {
  return authWriteAllowed;
}

export const db = new Dexie('PortfolioTrackerDB') as Dexie & {
  profiles: EntityTable<Profile, 'id'>;
  accounts: EntityTable<Account, 'id'>;
  holdings: EntityTable<Holding, 'id'>;
  lots: EntityTable<PositionLot, 'id'>;
  clusters: EntityTable<Cluster, 'id'>;
  rules: EntityTable<AutoTagRule, 'id'>;
  cashLedger: EntityTable<CashLedgerTransaction, 'id'>;
  exchangeRates: EntityTable<StoredExchangeRate, 'pair'>;
  dividends: EntityTable<DividendTransaction, 'id'>;
  salaryConfigs: EntityTable<SalaryConfig, 'profileId'>;
  expenseCategories: EntityTable<ExpenseCategory, 'id'>;
  closedPositions: EntityTable<ClosedPosition, 'id'>;
  recommendations: EntityTable<AnalystRecommendation, 'id'>;
};

// Block every Dexie mutation when user is not authenticated (except internal logout/switch wipe)
db.use({
  stack: 'dbcore',
  name: 'AuthWriteGuard',
  create(downlevelDatabase: DBCore): DBCore {
    return {
      ...downlevelDatabase,
      table(tableName: string) {
        const downlevelTable = downlevelDatabase.table(tableName);
        return {
          ...downlevelTable,
          mutate(req) {
            if (!authWriteAllowed && internalWipeDepth === 0) {
              return Promise.reject(
                new Error('Nelze zapisovat do databáze bez přihlášení (Unauthenticated write blocked)')
              );
            }
            return downlevelTable.mutate(req);
          },
        };
      },
    };
  },
});

export async function clearAllTablesForSessionReset(): Promise<void> {
  internalWipeDepth += 1;
  try {
    await db.transaction('rw', db.tables, async () => {
      for (const table of db.tables) {
        await table.clear();
      }
    });
  } finally {
    internalWipeDepth = Math.max(0, internalWipeDepth - 1);
  }
}

// Dexie Version 1 (Initial schema)
db.version(1).stores({
  accounts: 'id, brokerId, accountNumber',
  holdings: 'id, accountId, normalizedTicker, rawTicker, clusterId, assetClass',
  lots: 'id, accountId, holdingId, ticketId',
  clusters: 'id, name',
  rules: 'id, pattern, assignedClusterId',
  cashLedger: 'id, accountId, type, timeUtc',
  exchangeRates: 'pair, timestamp',
});

// Dexie Version 2: Multi-Profile schema (no hardcoded personal seed)
db.version(2).stores({
  profiles: 'id, isDefault, createdAt',
  accounts: 'id, profileId, brokerId, accountNumber',
  holdings: 'id, profileId, accountId, normalizedTicker, clusterId, assetClass',
  lots: 'id, profileId, accountId, holdingId, ticketId',
  clusters: 'id, profileId, name',
  rules: 'id, profileId, pattern, assignedClusterId',
  cashLedger: 'id, profileId, accountId, type, timeUtc',
  exchangeRates: 'pair, timestamp',
});

// Dexie Version 3: Personal Finance, Dividends & Budget Expansion (no hardcoded personal seed)
db.version(3).stores({
  profiles: 'id, isDefault, createdAt',
  accounts: 'id, profileId, brokerId, accountNumber',
  holdings: 'id, profileId, accountId, normalizedTicker, clusterId, assetClass',
  lots: 'id, profileId, accountId, holdingId, ticketId',
  clusters: 'id, profileId, name',
  rules: 'id, profileId, pattern, assignedClusterId',
  cashLedger: 'id, profileId, accountId, type, timeUtc',
  exchangeRates: 'pair, timestamp',
  dividends:
    'id, profileId, accountId, normalizedTicker, isin, paymentDateUtc, yearMonth, [profileId+yearMonth], [profileId+normalizedTicker]',
  salaryConfigs: 'profileId, paydayDayOfMonth, updatedAt',
  expenseCategories: 'id, profileId, name, isEssential',
});

// Dexie Version 4: Realized Closed Positions & Performance Tracker
db.version(4).stores({
  profiles: 'id, isDefault, createdAt',
  accounts: 'id, profileId, brokerId, accountNumber',
  holdings: 'id, profileId, accountId, normalizedTicker, clusterId, assetClass',
  lots: 'id, profileId, accountId, holdingId, ticketId',
  clusters: 'id, profileId, name',
  rules: 'id, profileId, pattern, assignedClusterId',
  cashLedger: 'id, profileId, accountId, type, timeUtc',
  exchangeRates: 'pair, timestamp',
  dividends:
    'id, profileId, accountId, normalizedTicker, isin, paymentDateUtc, yearMonth, [profileId+yearMonth], [profileId+normalizedTicker]',
  salaryConfigs: 'profileId, paydayDayOfMonth, updatedAt',
  expenseCategories: 'id, profileId, name, isEssential',
  closedPositions:
    'id, profileId, accountId, normalizedTicker, closeDateUtc, isTimeTestExempt, [profileId+closeDateUtc]',
});

// Dexie Version 5: External API / MCP Analyst Recommendations
db.version(5).stores({
  profiles: 'id, isDefault, createdAt',
  accounts: 'id, profileId, brokerId, accountNumber',
  holdings: 'id, profileId, accountId, normalizedTicker, clusterId, assetClass',
  lots: 'id, profileId, accountId, holdingId, ticketId',
  clusters: 'id, profileId, name',
  rules: 'id, profileId, pattern, assignedClusterId',
  cashLedger: 'id, profileId, accountId, type, timeUtc',
  exchangeRates: 'pair, timestamp',
  dividends:
    'id, profileId, accountId, normalizedTicker, isin, paymentDateUtc, yearMonth, [profileId+yearMonth], [profileId+normalizedTicker]',
  salaryConfigs: 'profileId, paydayDayOfMonth, updatedAt',
  expenseCategories: 'id, profileId, name, isEssential',
  closedPositions:
    'id, profileId, accountId, normalizedTicker, closeDateUtc, isTimeTestExempt, [profileId+closeDateUtc]',
  recommendations: 'id, profileId, ticker, status, createdAt',
});
