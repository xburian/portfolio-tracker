import { StorageAdapter } from '../storage/storageAdapter.js';
import type { CurrencyCode } from '../../src/types/portfolio.js';
import { PortfolioRepo } from './portfolioRepo.js';

const DEFAULT_FX_EUR: Record<string, number> = {
  EUR: 1.0,
  CZK: 25.25,
  USD: 1.085,
  GBP: 0.855,
};

function convertCurrency(
  amount: number,
  from: string,
  to: string,
  eurRates: Record<string, number>
): number {
  if (!Number.isFinite(amount) || from === to) return amount;
  const fromRate = from === 'EUR' ? 1 : eurRates[from] || DEFAULT_FX_EUR[from] || 1;
  const toRate = to === 'EUR' ? 1 : eurRates[to] || DEFAULT_FX_EUR[to] || 1;
  return (amount / fromRate) * toRate;
}

export interface HoldingAnalysisItem {
  id: string;
  ticker: string;
  name: string;
  isin?: string;
  brokerId: string;
  assetClass: string;
  instrumentCurrency: CurrencyCode;
  quantity: number;
  averageOpenPrice: number;
  currentPrice: number;
  costBasisTarget: number;
  marketValueTarget: number;
  unrealizedProfitTarget: number;
  unrealizedProfitPercent: number;
  weightPct: number;
  clusterId?: string;
  notes?: string;
  taxTimeTest: {
    exemptQuantity: number;
    taxableQuantity: number;
    exemptPct: number;
    nextExemptionDate?: string;
  };
}

export interface PortfolioAnalysisResult {
  profileId: string;
  displayCurrency: CurrencyCode;
  revision: number;
  generatedAt: string;
  summary: {
    totalSecuritiesValue: number;
    totalCashValue: number;
    totalNav: number;
    totalCostBasis: number;
    totalUnrealizedProfit: number;
    totalUnrealizedProfitPercent: number;
    holdingsCount: number;
    accountsCount: number;
    hhi: number;
    effectiveHoldingsCount: number;
    top1ConcentrationPct: number;
    top5ConcentrationPct: number;
    totalDividendsNetTarget: number;
    openRecommendationsCount: number;
  };
  currencyExposure: Array<{
    currency: string;
    valueTarget: number;
    weightPct: number;
  }>;
  holdings: HoldingAnalysisItem[];
}

export class PortfolioAnalysisService {
  static async loadEurRates(storage: StorageAdapter): Promise<Record<string, number>> {
    const raw = await storage.get('cache:fx:EUR');
    if (raw) {
      try {
        return JSON.parse(raw) as Record<string, number>;
      } catch {
        // fallback
      }
    }
    return DEFAULT_FX_EUR;
  }

  static async analyze(
    storage: StorageAdapter,
    userId: string,
    options?: {
      profileId?: string;
      displayCurrency?: CurrencyCode;
    }
  ): Promise<PortfolioAnalysisResult> {
    const [{ data, preferences, meta }, eurRates] = await Promise.all([
      PortfolioRepo.load(storage, userId),
      this.loadEurRates(storage),
    ]);

    const displayCurrency: CurrencyCode =
      options?.displayCurrency || preferences?.displayCurrency || 'CZK';
    const profileId = options?.profileId || preferences?.activeProfileId || 'consolidated';
    const filterByProfile = profileId && profileId !== 'consolidated';

    const accounts = filterByProfile
      ? data.accounts.filter((a) => a.profileId === profileId)
      : data.accounts;
    const holdings = filterByProfile
      ? data.holdings.filter((h) => h.profileId === profileId)
      : data.holdings;
    const lots = filterByProfile
      ? data.lots.filter((l) => l.profileId === profileId)
      : data.lots;
    const dividends = filterByProfile
      ? data.dividends.filter((d) => d.profileId === profileId)
      : data.dividends;
    const recommendations = filterByProfile
      ? data.recommendations.filter((r) => r.profileId === profileId)
      : data.recommendations;

    // Overlay any cached live quotes
    const uniqueTickers = Array.from(new Set(holdings.map((h) => h.normalizedTicker)));
    const quoteMap = new Map<string, number>();
    if (uniqueTickers.length > 0) {
      const cachedQuotes = await storage.mget(uniqueTickers.map((t) => `cache:quote:${t}`));
      uniqueTickers.forEach((t, idx) => {
        const raw = cachedQuotes[idx];
        if (!raw) return;
        try {
          const q = JSON.parse(raw) as { price?: number };
          if (typeof q.price === 'number' && q.price > 0) {
            quoteMap.set(t, q.price);
          }
        } catch {
          // ignore
        }
      });
    }

    const nowMs = Date.now();
    const THREE_YEARS_MS = 3 * 365.25 * 86_400_000;

    let totalSecuritiesValue = 0;
    let totalCostBasis = 0;
    const currencyTotals = new Map<string, number>();

    const rawItems = holdings
      .filter((h) => h.totalQuantity > 0)
      .map((h) => {
        const livePrice = quoteMap.get(h.normalizedTicker) ?? h.currentPrice;
        const costNative = h.totalQuantity * h.averageOpenPrice;
        const valueNative = h.totalQuantity * livePrice;

        const costBasisTarget = convertCurrency(
          costNative,
          h.instrumentCurrency,
          displayCurrency,
          eurRates
        );
        const marketValueTarget = convertCurrency(
          valueNative,
          h.instrumentCurrency,
          displayCurrency,
          eurRates
        );
        const unrealizedProfitTarget = marketValueTarget - costBasisTarget;
        const unrealizedProfitPercent =
          costBasisTarget > 0 ? (unrealizedProfitTarget / costBasisTarget) * 100 : 0;

        totalSecuritiesValue += marketValueTarget;
        totalCostBasis += costBasisTarget;
        currencyTotals.set(
          h.instrumentCurrency,
          (currencyTotals.get(h.instrumentCurrency) || 0) + marketValueTarget
        );

        // Czech 3-year time test per lot
        const hLots = lots.filter((l) => l.holdingId === h.id && l.type !== 'SELL');
        let exemptQuantity = 0;
        let taxableQuantity = 0;
        let earliestNextMs: number | null = null;

        for (const lot of hLots) {
          const openMs = new Date(lot.openDateUtc).getTime();
          if (Number.isNaN(openMs)) {
            taxableQuantity += lot.quantity;
            continue;
          }
          const exemptAtMs = openMs + THREE_YEARS_MS;
          if (nowMs >= exemptAtMs) {
            exemptQuantity += lot.quantity;
          } else {
            taxableQuantity += lot.quantity;
            if (earliestNextMs === null || exemptAtMs < earliestNextMs) {
              earliestNextMs = exemptAtMs;
            }
          }
        }

        const totalLotQty = exemptQuantity + taxableQuantity;
        const exemptPct = totalLotQty > 0 ? (exemptQuantity / totalLotQty) * 100 : 0;

        return {
          id: h.id,
          ticker: h.normalizedTicker,
          name: h.name,
          isin: h.isin,
          brokerId: h.brokerId,
          assetClass: h.assetClass,
          instrumentCurrency: h.instrumentCurrency,
          quantity: h.totalQuantity,
          averageOpenPrice: h.averageOpenPrice,
          currentPrice: livePrice,
          costBasisTarget: Math.round(costBasisTarget * 100) / 100,
          marketValueTarget: Math.round(marketValueTarget * 100) / 100,
          unrealizedProfitTarget: Math.round(unrealizedProfitTarget * 100) / 100,
          unrealizedProfitPercent: Math.round(unrealizedProfitPercent * 100) / 100,
          weightPct: 0,
          clusterId: h.clusterId,
          notes: h.notes,
          taxTimeTest: {
            exemptQuantity,
            taxableQuantity,
            exemptPct: Math.round(exemptPct * 100) / 100,
            nextExemptionDate: earliestNextMs ? new Date(earliestNextMs).toISOString().slice(0, 10) : undefined,
          },
        };
      });

    let totalCashValue = 0;
    for (const acc of accounts) {
      for (const [curr, bal] of Object.entries(acc.cashBalances || {})) {
        if (typeof bal === 'number' && bal !== 0) {
          const val = convertCurrency(bal, curr, displayCurrency, eurRates);
          totalCashValue += val;
          currencyTotals.set(curr, (currencyTotals.get(curr) || 0) + val);
        }
      }
    }

    const totalNav = totalSecuritiesValue + totalCashValue;

    const holdingsWithWeights: HoldingAnalysisItem[] = rawItems
      .map((item) => ({
        ...item,
        weightPct:
          totalSecuritiesValue > 0
            ? Math.round((item.marketValueTarget / totalSecuritiesValue) * 10000) / 100
            : 0,
      }))
      .sort((a, b) => b.marketValueTarget - a.marketValueTarget);

    let hhi = 0;
    for (const item of holdingsWithWeights) {
      const w = item.weightPct / 100;
      hhi += w * w;
    }

    const top1ConcentrationPct = holdingsWithWeights[0]?.weightPct || 0;
    const top5ConcentrationPct = holdingsWithWeights
      .slice(0, 5)
      .reduce((acc, h) => acc + h.weightPct, 0);

    const totalDividendsNetTarget = dividends.reduce(
      (acc, d) => acc + convertCurrency(d.netAmount, d.currency, displayCurrency, eurRates),
      0
    );

    const currencyExposure = Array.from(currencyTotals.entries())
      .map(([currency, valueTarget]) => ({
        currency,
        valueTarget: Math.round(valueTarget * 100) / 100,
        weightPct: totalNav > 0 ? Math.round((valueTarget / totalNav) * 10000) / 100 : 0,
      }))
      .sort((a, b) => b.valueTarget - a.valueTarget);

    const totalUnrealizedProfit = totalSecuritiesValue - totalCostBasis;
    const totalUnrealizedProfitPercent =
      totalCostBasis > 0 ? (totalUnrealizedProfit / totalCostBasis) * 100 : 0;

    return {
      profileId,
      displayCurrency,
      revision: meta?.revision ?? 0,
      generatedAt: new Date().toISOString(),
      summary: {
        totalSecuritiesValue: Math.round(totalSecuritiesValue * 100) / 100,
        totalCashValue: Math.round(totalCashValue * 100) / 100,
        totalNav: Math.round(totalNav * 100) / 100,
        totalCostBasis: Math.round(totalCostBasis * 100) / 100,
        totalUnrealizedProfit: Math.round(totalUnrealizedProfit * 100) / 100,
        totalUnrealizedProfitPercent: Math.round(totalUnrealizedProfitPercent * 100) / 100,
        holdingsCount: holdingsWithWeights.length,
        accountsCount: accounts.length,
        hhi: Math.round(hhi * 10000) / 10000,
        effectiveHoldingsCount: hhi > 0 ? Math.round((1 / hhi) * 100) / 100 : 0,
        top1ConcentrationPct: Math.round(top1ConcentrationPct * 100) / 100,
        top5ConcentrationPct: Math.round(top5ConcentrationPct * 100) / 100,
        totalDividendsNetTarget: Math.round(totalDividendsNetTarget * 100) / 100,
        openRecommendationsCount: recommendations.filter((r) => r.status === 'OPEN').length,
      },
      currencyExposure,
      holdings: holdingsWithWeights,
    };
  }
}
