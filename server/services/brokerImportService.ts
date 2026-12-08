import { z } from 'zod';
import { StorageAdapter } from '../storage/storageAdapter.js';
import { brokerRegistry } from '../../src/lib/parsers/registry.js';
import { MarketPriceService } from '../../src/lib/services/marketPriceService.js';
import { CurrencyService } from '../../src/lib/services/currencyService.js';
import type { FileSnapshot, IngestionResult } from '../../src/types/broker.js';
import type {
  Account,
  BrokerId,
  CashLedgerTransaction,
  ClosedPosition,
  CurrencyCode,
  Holding,
  PositionLot,
  Profile,
} from '../../src/types/portfolio.js';
import type { DividendTransaction } from '../../src/types/dividend.js';
import { PortfolioRepo } from './portfolioRepo.js';

export type ImportMode = 'replace_account' | 'upsert_transactions';

export interface ImportSummary {
  accountId: string;
  accountName: string;
  brokerId: BrokerId;
  profileId: string;
  mode: ImportMode;
  holdingsCount: number;
  lotsCount: number;
  cashOperationsCount: number;
  dividendsCount: number;
  closedPositionsCount: number;
  warnings: string[];
  revision: number;
}

export const upsertTransactionsSchema = z.object({
  profileId: z.string().min(1).max(128).optional(),
  mode: z.enum(['replace_account', 'upsert_transactions']).default('upsert_transactions'),
  account: z.object({
    brokerId: z.enum(['XTB', 'DEGIRO', 'IBKR', 'PORTU', 'GENERIC_CSV', 'BANK', 'CASH']),
    accountNumber: z.string().trim().min(1).max(80),
    accountName: z.string().trim().min(1).max(120).optional(),
    baseCurrency: z.enum(['CZK', 'EUR', 'USD', 'GBP']).default('CZK'),
    cashBalances: z.record(z.enum(['CZK', 'EUR', 'USD', 'GBP']), z.number()).optional(),
  }),
  lots: z
    .array(
      z.object({
        ticketId: z.string().trim().min(1).max(120),
        ticker: z.string().trim().min(1).max(32),
        name: z.string().trim().max(160).optional(),
        isin: z.string().trim().max(24).optional(),
        assetClass: z
          .enum(['EQUITY', 'ETF', 'COMMODITY', 'CRYPTO', 'BOND', 'CASH', 'OTHER'])
          .default('EQUITY'),
        type: z.enum(['BUY', 'SELL']).default('BUY'),
        quantity: z.number().positive(),
        openPrice: z.number().nonnegative(),
        openDateUtc: z.string().min(4),
        instrumentCurrency: z.enum(['CZK', 'EUR', 'USD', 'GBP']),
        reportedCurrentPrice: z.number().nonnegative().optional(),
        reportedNetProfit: z.number().optional(),
      })
    )
    .default([]),
  cashOperations: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(120).optional(),
        type: z.enum([
          'DEPOSIT',
          'WITHDRAWAL',
          'DIVIDEND',
          'TAX',
          'INTEREST',
          'FEE',
          'TRANSFER',
          'OTHER',
        ]),
        amount: z.number(),
        currency: z.enum(['CZK', 'EUR', 'USD', 'GBP']),
        timeUtc: z.string().min(4),
        comment: z.string().max(400).optional(),
        relatedTicketId: z.string().max(120).optional(),
      })
    )
    .default([]),
  dividends: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(120).optional(),
        ticker: z.string().trim().min(1).max(32),
        isin: z.string().trim().max(24).optional(),
        name: z.string().trim().max(160).optional(),
        exDateUtc: z.string().optional(),
        payDateUtc: z.string().min(4),
        grossAmount: z.number(),
        withholdingTax: z.number().default(0),
        netAmount: z.number(),
        currency: z.enum(['CZK', 'EUR', 'USD', 'GBP']),
      })
    )
    .default([]),
});

function buildDefaultCashBalances(
  partial?: Partial<Record<CurrencyCode, number>>
): Record<CurrencyCode, number> {
  return {
    CZK: partial?.CZK ?? 0,
    EUR: partial?.EUR ?? 0,
    USD: partial?.USD ?? 0,
    GBP: partial?.GBP ?? 0,
  };
}

function getFileExtension(fileName: string): string {
  const parts = fileName.split('.');
  return parts.length > 1 ? `.${parts[parts.length - 1].toLowerCase()}` : '';
}

export class BrokerImportService {
  static async importStatement(
    storage: StorageAdapter,
    userId: string,
    input: {
      fileName: string;
      data: ArrayBuffer | Uint8Array | string;
      profileId?: string;
      mode?: ImportMode;
    }
  ): Promise<ImportSummary> {
    const ext = getFileExtension(input.fileName);
    const sizeBytes =
      typeof input.data === 'string'
        ? Buffer.byteLength(input.data, 'utf8')
        : input.data.byteLength;

    const snapshot: FileSnapshot = {
      fileName: input.fileName,
      fileExtension: ext,
      sizeBytes,
      data: input.data,
    };

    const result = await brokerRegistry.detectAndParse(snapshot);
    return this.commitIngestionResult(storage, userId, result, {
      profileId: input.profileId,
      mode: input.mode || 'replace_account',
    });
  }

  static async upsertTransactions(
    storage: StorageAdapter,
    userId: string,
    rawInput: z.input<typeof upsertTransactionsSchema>
  ): Promise<ImportSummary> {
    const parsed = upsertTransactionsSchema.parse(rawInput);
    const accountNumber = parsed.account.accountNumber;
    const brokerId = parsed.account.brokerId;

    const holdingsMap = new Map<string, IngestionResult['holdings'][number]>();
    for (const l of parsed.lots) {
      if (!holdingsMap.has(l.ticker)) {
        holdingsMap.set(l.ticker, {
          rawTicker: l.ticker,
          name: l.name || l.ticker,
          isin: l.isin,
          assetClass: l.assetClass,
          instrumentCurrency: l.instrumentCurrency,
          reportedCurrentPrice: l.reportedCurrentPrice,
        });
      }
    }

    const ingestion: IngestionResult = {
      account: {
        brokerId,
        accountNumber,
        accountName: parsed.account.accountName || `${brokerId} ${accountNumber}`,
        baseCurrency: parsed.account.baseCurrency,
        cashBalances: buildDefaultCashBalances(parsed.account.cashBalances),
      },
      holdings: Array.from(holdingsMap.values()),
      lots: parsed.lots.map((l) => ({
        ticketId: l.ticketId,
        holdingRawTicker: l.ticker,
        type: l.type,
        quantity: l.quantity,
        openPrice: l.openPrice,
        openDateUtc: l.openDateUtc,
        instrumentCurrency: l.instrumentCurrency,
        reportedCurrentPrice: l.reportedCurrentPrice,
        reportedNetProfit: l.reportedNetProfit,
      })),
      cashOperations: parsed.cashOperations.map((op, idx) => ({
        id: op.id || `${brokerId.toLowerCase()}-${accountNumber}-cash-${idx}-${op.timeUtc}`,
        accountId: '',
        type: op.type,
        amount: op.amount,
        currency: op.currency,
        timeUtc: op.timeUtc,
        comment: op.comment,
        relatedTicketId: op.relatedTicketId,
      })),
      dividends: parsed.dividends.map((d, idx) => ({
        id: d.id || `${brokerId.toLowerCase()}-${accountNumber}-div-${d.ticker}-${d.payDateUtc}-${idx}`,
        profileId: parsed.profileId || 'profile_default',
        accountId: '',
        brokerId,
        rawTicker: d.ticker,
        normalizedTicker: MarketPriceService.normalizeTicker(d.ticker, d.isin),
        isin: d.isin,
        paymentDateUtc: d.payDateUtc,
        yearMonth: d.payDateUtc.slice(0, 7),
        grossAmount: d.grossAmount,
        withholdingTax: d.withholdingTax,
        netAmount: d.netAmount,
        currency: d.currency,
        fxRateToCZK: 1,
        grossAmountCZK: d.grossAmount,
        withholdingTaxCZK: d.withholdingTax,
        netAmountCZK: d.netAmount,
      })),
      warnings: [],
    };

    return this.commitIngestionResult(storage, userId, ingestion, {
      profileId: parsed.profileId,
      mode: parsed.mode,
    });
  }

  static async commitIngestionResult(
    storage: StorageAdapter,
    userId: string,
    result: IngestionResult,
    options?: { profileId?: string; mode?: ImportMode }
  ): Promise<ImportSummary> {
    const mode: ImportMode = options?.mode || 'replace_account';
    const { data } = await PortfolioRepo.load(storage, userId);

    // Ensure at least one profile exists
    const profiles: Profile[] = [...data.profiles];
    if (profiles.length === 0) {
      profiles.push({
        id: options?.profileId || 'profile_default',
        name: 'Hlavní portfolio',
        avatarColor: '#6366F1',
        isDefault: true,
        createdAt: new Date().toISOString(),
      });
    }

    const defaultProfile = profiles.find((p) => p.isDefault) || profiles[0];
    const targetProfileId =
      options?.profileId && options.profileId !== 'consolidated'
        ? options.profileId
        : defaultProfile.id;

    if (!profiles.some((p) => p.id === targetProfileId)) {
      profiles.push({
        id: targetProfileId,
        name: targetProfileId,
        avatarColor: '#10B981',
        isDefault: false,
        createdAt: new Date().toISOString(),
      });
    }

    const accountId = `${targetProfileId}:${result.account.brokerId.toLowerCase()}-${result.account.accountNumber}`;
    const legacyAccountId = `${result.account.brokerId.toLowerCase()}-${result.account.accountNumber}`;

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

    const existingHoldingsForAcc = data.holdings.filter((h) => h.accountId === accountId);
    const lockedByHoldingId = new Map(
      existingHoldingsForAcc.filter((h) => h.manualClusterLocked).map((h) => [h.id, h])
    );
    const existingHoldingById = new Map(existingHoldingsForAcc.map((h) => [h.id, h]));

    const isinByRawTicker = new Map<string, string | undefined>(
      result.holdings.map((h) => [h.rawTicker, h.isin])
    );

    const incomingLots: PositionLot[] = result.lots.map((l) => ({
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

    const isOtherAccount = (item: { accountId?: string }) =>
      item.accountId !== accountId && item.accountId !== legacyAccountId;

    let nextLots: PositionLot[];
    let nextCashLedger: CashLedgerTransaction[];
    let nextDividends: DividendTransaction[];
    let nextClosedPositions: ClosedPosition[];

    if (mode === 'replace_account') {
      nextLots = [...data.lots.filter(isOtherAccount), ...incomingLots];
      const incomingCash = (result.cashOperations || []).map((op) => ({
        ...op,
        profileId: targetProfileId,
        accountId,
      }));
      nextCashLedger = [...data.cashLedger.filter(isOtherAccount), ...incomingCash];

      const incomingDivs = (result.dividends || []).map((div) => {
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
      nextDividends = [...data.dividends.filter(isOtherAccount), ...incomingDivs];

      const incomingClosed = (result.closedPositions || []).map((cp) => ({
        ...cp,
        profileId: targetProfileId,
        accountId,
      }));
      nextClosedPositions = [...data.closedPositions.filter(isOtherAccount), ...incomingClosed];
    } else {
      // upsert_transactions: merge by id
      const lotMap = new Map(data.lots.filter((l) => l.accountId !== legacyAccountId).map((l) => [l.id, l]));
      for (const l of incomingLots) lotMap.set(l.id, l);
      nextLots = Array.from(lotMap.values());

      const cashMap = new Map(
        data.cashLedger.filter((c) => c.accountId !== legacyAccountId).map((c) => [c.id, c])
      );
      for (const op of result.cashOperations || []) {
        const item = { ...op, profileId: targetProfileId, accountId };
        cashMap.set(item.id, item);
      }
      nextCashLedger = Array.from(cashMap.values());

      const divMap = new Map(
        data.dividends.filter((d) => d.accountId !== legacyAccountId).map((d) => [d.id, d])
      );
      for (const div of result.dividends || []) {
        const fxRate = CurrencyService.getRate(div.currency, 'CZK');
        const item: DividendTransaction = {
          ...div,
          profileId: targetProfileId,
          accountId,
          fxRateToCZK: fxRate,
          grossAmountCZK: Math.round(div.grossAmount * fxRate * 100) / 100,
          withholdingTaxCZK: Math.round(div.withholdingTax * fxRate * 100) / 100,
          netAmountCZK: Math.round(div.netAmount * fxRate * 100) / 100,
        };
        divMap.set(item.id, item);
      }
      nextDividends = Array.from(divMap.values());

      const closedMap = new Map(
        data.closedPositions.filter((c) => c.accountId !== legacyAccountId).map((c) => [c.id, c])
      );
      for (const cp of result.closedPositions || []) {
        const item = { ...cp, profileId: targetProfileId, accountId };
        closedMap.set(item.id, item);
      }
      nextClosedPositions = Array.from(closedMap.values());
    }

    // Recompute holdings for this account from nextLots
    const accountLots = nextLots.filter((l) => l.accountId === accountId);
    const incomingHoldingsById = new Map<string, IngestionResult['holdings'][number]>();
    for (const h of result.holdings) {
      const norm = MarketPriceService.normalizeTicker(h.rawTicker, h.isin);
      incomingHoldingsById.set(`${accountId}:${norm}`, h);
    }

    const allAccountHoldingIds = new Set<string>([
      ...incomingHoldingsById.keys(),
      ...(mode === 'upsert_transactions' ? existingHoldingsForAcc.map((h) => h.id) : []),
    ]);

    const rebuiltAccountHoldings: Holding[] = [];
    for (const holdingId of allAccountHoldingIds) {
      const hLots = accountLots.filter((l) => l.holdingId === holdingId);
      const incomingMeta = incomingHoldingsById.get(holdingId);
      const prevMeta = existingHoldingById.get(holdingId);
      const lockedPrev = lockedByHoldingId.get(holdingId);

      const totalQuantity = hLots.reduce(
        (acc, l) => acc + (l.type === 'SELL' ? -l.quantity : l.quantity),
        0
      );
      const buyLots = hLots.filter((l) => l.type !== 'SELL');
      const totalBuyQty = buyLots.reduce((acc, l) => acc + l.quantity, 0);
      const totalBuyCost = buyLots.reduce((acc, l) => acc + l.quantity * l.openPrice, 0);
      const avgPrice = totalBuyQty > 0 ? totalBuyCost / totalBuyQty : prevMeta?.averageOpenPrice || 0;

      const normTicker =
        incomingMeta
          ? MarketPriceService.normalizeTicker(incomingMeta.rawTicker, incomingMeta.isin)
          : prevMeta?.normalizedTicker || holdingId.split(':')[2] || holdingId;

      const holding: Holding = {
        id: holdingId,
        profileId: targetProfileId,
        accountId,
        brokerId: result.account.brokerId,
        rawTicker: incomingMeta?.rawTicker || prevMeta?.rawTicker || normTicker,
        normalizedTicker: normTicker,
        name: incomingMeta?.name || prevMeta?.name || normTicker,
        isin: incomingMeta?.isin || prevMeta?.isin,
        assetClass: incomingMeta?.assetClass || prevMeta?.assetClass || 'EQUITY',
        instrumentCurrency:
          incomingMeta?.instrumentCurrency || prevMeta?.instrumentCurrency || result.account.baseCurrency,
        totalQuantity,
        averageOpenPrice: avgPrice,
        currentPrice: incomingMeta?.reportedCurrentPrice || prevMeta?.currentPrice || avgPrice,
        previousClosePrice: prevMeta?.previousClosePrice,
        lastPriceUpdate: new Date().toISOString(),
        clusterId: lockedPrev?.clusterId || prevMeta?.clusterId,
        manualClusterLocked: lockedPrev?.manualClusterLocked ?? prevMeta?.manualClusterLocked,
        tags: lockedPrev ? lockedPrev.tags : prevMeta?.tags || [],
        benchmark: lockedPrev?.benchmark || prevMeta?.benchmark,
        notes: prevMeta?.notes,
      };
      rebuiltAccountHoldings.push(holding);
    }

    const nextHoldings = [
      ...data.holdings.filter(isOtherAccount),
      ...rebuiltAccountHoldings,
    ];

    const nextAccounts = [
      ...data.accounts.filter((a) => a.id !== accountId && a.id !== legacyAccountId),
      account,
    ];

    const meta = await PortfolioRepo.save(
      storage,
      userId,
      {
        profiles,
        accounts: nextAccounts,
        holdings: nextHoldings,
        lots: nextLots,
        cashLedger: nextCashLedger,
        dividends: nextDividends,
        closedPositions: nextClosedPositions,
      },
      { mergeExistingCounts: true }
    );

    return {
      accountId,
      accountName: account.name,
      brokerId: account.brokerId,
      profileId: targetProfileId,
      mode,
      holdingsCount: rebuiltAccountHoldings.length,
      lotsCount: incomingLots.length,
      cashOperationsCount: result.cashOperations?.length || 0,
      dividendsCount: result.dividends?.length || 0,
      closedPositionsCount: result.closedPositions?.length || 0,
      warnings: result.warnings || [],
      revision: meta.revision,
    };
  }
}
