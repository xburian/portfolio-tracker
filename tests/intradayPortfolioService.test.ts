import { describe, it, expect, beforeEach } from 'vitest';
import { IntradayPortfolioService } from '../src/lib/services/intradayPortfolioService';
import { CurrencyService } from '../src/lib/services/currencyService';
import { Holding, IntradaySeries, ValuationDetail } from '../src/types/portfolio';

function makeHolding(overrides: Partial<Holding> = {}): Holding {
  return {
    id: 'acc1:AAPL',
    accountId: 'acc1',
    brokerId: 'XTB',
    rawTicker: 'AAPL.US',
    normalizedTicker: 'AAPL',
    name: 'Apple Inc.',
    assetClass: 'EQUITY',
    instrumentCurrency: 'USD',
    totalQuantity: 10,
    averageOpenPrice: 150,
    currentPrice: 200,
    previousClosePrice: 195,
    lastPriceUpdate: '2026-12-08T09:00:00Z',
    tags: [],
    ...overrides,
  };
}

function makeValuation(holding: Holding, marketValueTarget: number): ValuationDetail {
  return {
    holding,
    quantity: holding.totalQuantity,
    instrumentCurrency: holding.instrumentCurrency,
    currentPriceNative: holding.currentPrice,
    costBasisNative: holding.totalQuantity * holding.averageOpenPrice,
    marketValueNative: holding.totalQuantity * holding.currentPrice,
    unrealizedProfitNative: 0,
    unrealizedProfitPercent: 0,
    targetCurrency: 'CZK',
    exchangeRateNativeToTarget: 20,
    currentPriceTarget: holding.currentPrice * 20,
    costBasisTarget: 0,
    marketValueTarget,
    unrealizedProfitTarget: 0,
    pureAssetGainTarget: 0,
    fxGainTarget: 0,
    weightInPortfolio: 0,
  };
}

describe('IntradayPortfolioService', () => {
  beforeEach(() => {
    CurrencyService.resetForTests();
    CurrencyService.hydrateRates({ EUR: 1.0, CZK: 25.0, USD: 1.25, GBP: 0.85 });
    // USD -> CZK = 25 / 1.25 = 20
  });

  it('builds a 24h timeline with forward-fill across multiple markets and computes drill-down', () => {
    const nowSec = 1796720400; // aligned to 15m (900s)
    const nowMs = nowSec * 1000;
    const windowStartSec = nowSec - 24 * 60 * 60;

    const aapl = makeHolding({
      id: 'acc1:AAPL',
      normalizedTicker: 'AAPL',
      instrumentCurrency: 'USD',
      totalQuantity: 10,
      previousClosePrice: 190,
      currentPrice: 200,
    });
    const sxr8 = makeHolding({
      id: 'acc1:SXR8.DE',
      rawTicker: 'SXR8.DE',
      normalizedTicker: 'SXR8.DE',
      name: 'iShares Core S&P 500',
      assetClass: 'ETF',
      instrumentCurrency: 'EUR',
      totalQuantity: 2,
      previousClosePrice: 500,
      currentPrice: 510,
    });
    const cashHolding = makeHolding({
      id: 'acc1:cash:CZK',
      rawTicker: 'CZK',
      normalizedTicker: 'CZK',
      name: 'Hotovost CZK',
      assetClass: 'CASH',
      instrumentCurrency: 'CZK',
      totalQuantity: 10000,
      currentPrice: 1,
      previousClosePrice: 1,
    });

    const valuations = [
      makeValuation(aapl, 40000),
      makeValuation(sxr8, 25500),
      makeValuation(cashHolding, 10000),
    ];

    const seriesMap: Record<string, IntradaySeries> = {
      AAPL: {
        symbol: 'AAPL',
        currency: 'USD',
        previousClose: 190,
        timestamps: [
          windowStartSec - 3600, // prior to 24h window -> seeds 192
          windowStartSec + 3600 * 10,
          windowStartSec + 3600 * 20,
        ],
        closes: [192, 198, 200],
      },
      'SXR8.DE': {
        symbol: 'SXR8.DE',
        currency: 'EUR',
        previousClose: 500,
        timestamps: [
          windowStartSec - 1800, // seeds 500
          windowStartSec + 3600 * 23, // EU opens near end
        ],
        closes: [500, 510],
      },
    };

    const timeline = IntradayPortfolioService.build24hTimeline(valuations, seriesMap, 'CZK', {
      includeCash: true,
      nowMs,
    });

    expect(timeline.isWeekendFallback).toBe(false);
    expect(timeline.points.length).toBe(97); // 24h / 15m + 1

    // Start: AAPL = 10 * 192 * 20 = 38,400; SXR8 = 2 * 500 * 25 = 25,000; Cash = 10,000 -> 73,400
    expect(timeline.startValue).toBeCloseTo(73400, 2);
    // End: AAPL = 10 * 200 * 20 = 40,000; SXR8 = 2 * 510 * 25 = 25,500; Cash = 10,000 -> 75,500
    expect(timeline.endValue).toBeCloseTo(75500, 2);
    expect(timeline.changeValue).toBeCloseTo(2100, 2);
    expect(timeline.highValue).toBeCloseTo(75500, 2);
    expect(timeline.lowValue).toBeCloseTo(73400, 2);

    // Drill-down contributions sorted by absolute impact (AAPL +1600, SXR8 +500)
    expect(timeline.contributions).toHaveLength(2);
    expect(timeline.contributions[0].ticker).toBe('AAPL');
    expect(timeline.contributions[0].changeTarget).toBeCloseTo(1600, 2);
    expect(timeline.contributions[1].ticker).toBe('SXR8.DE');
    expect(timeline.contributions[1].changeTarget).toBeCloseTo(500, 2);
  });

  it('excludes cash when includeCash is false', () => {
    const nowSec = 1796720400;
    const aapl = makeHolding({
      normalizedTicker: 'AAPL',
      instrumentCurrency: 'USD',
      totalQuantity: 10,
      previousClosePrice: 190,
      currentPrice: 200,
    });
    const cashHolding = makeHolding({
      id: 'acc1:cash:CZK',
      assetClass: 'CASH',
      instrumentCurrency: 'CZK',
      totalQuantity: 10000,
      currentPrice: 1,
    });

    const timeline = IntradayPortfolioService.build24hTimeline(
      [makeValuation(aapl, 40000), makeValuation(cashHolding, 10000)],
      {
        AAPL: {
          symbol: 'AAPL',
          currency: 'USD',
          previousClose: 190,
          timestamps: [nowSec - 3600],
          closes: [200],
        },
      },
      'CZK',
      { includeCash: false, nowMs: nowSec * 1000 }
    );

    expect(timeline.startValue).toBeCloseTo(38000, 2); // 10 * 190 * 20
    expect(timeline.endValue).toBeCloseTo(40000, 2); // 10 * 200 * 20
  });

  it('falls back to latest trading session on weekends when no candles fall in literal last 24h', () => {
    const fridayCloseSec = 1796677200; // e.g. Friday evening
    const sundaySec = fridayCloseSec + 48 * 3600; // Sunday evening (>24h after last candle)

    const aapl = makeHolding({
      normalizedTicker: 'AAPL',
      instrumentCurrency: 'USD',
      totalQuantity: 10,
      previousClosePrice: 195,
      currentPrice: 200,
    });

    const timeline = IntradayPortfolioService.build24hTimeline(
      [makeValuation(aapl, 40000)],
      {
        AAPL: {
          symbol: 'AAPL',
          currency: 'USD',
          previousClose: 195,
          timestamps: [fridayCloseSec - 3600, fridayCloseSec],
          closes: [196, 200],
        },
      },
      'CZK',
      { includeCash: false, nowMs: sundaySec * 1000 }
    );

    expect(timeline.isWeekendFallback).toBe(true);
    expect(timeline.endValue).toBeCloseTo(40000, 2);
    expect(timeline.changeValue).toBeCloseTo(1000, 2); // 195 -> 200 * 10 * 20
  });
});
