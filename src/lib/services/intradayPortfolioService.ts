import {
  CurrencyCode,
  HoldingIntradayContribution,
  HoldingIntradayPoint,
  IntradaySeries,
  Portfolio24hTimeline,
  PortfolioIntradayPoint,
  ValuationDetail,
} from '@/types/portfolio';
import { CurrencyService } from '@/lib/services/currencyService';

const STEP_SEC = 15 * 60; // 15-minute buckets
const WINDOW_SEC = 24 * 60 * 60; // 24 hours

interface CleanCandle {
  t: number;
  p: number;
}

function extractCleanCandles(series?: IntradaySeries): CleanCandle[] {
  if (!series || !Array.isArray(series.timestamps) || !Array.isArray(series.closes)) {
    return [];
  }
  const candles: CleanCandle[] = [];
  const len = Math.min(series.timestamps.length, series.closes.length);
  for (let i = 0; i < len; i++) {
    const t = series.timestamps[i];
    const p = series.closes[i];
    if (typeof t === 'number' && Number.isFinite(t) && typeof p === 'number' && Number.isFinite(p) && p > 0) {
      candles.push({ t, p });
    }
  }
  candles.sort((a, b) => a.t - b.t);
  return candles;
}

function formatTimeLabel(unixSec: number, includeDate = false): string {
  const d = new Date(unixSec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!includeDate) {
    return `${hh}:${mm}`;
  }
  const day = d.getDate();
  const month = d.getMonth() + 1;
  return `${day}.${month}. ${hh}:${mm}`;
}

export class IntradayPortfolioService {
  /**
   * Builds a unified 24-hour portfolio value timeline and per-holding drill-down
   * contributions from Yahoo Finance intraday candle series.
   */
  static build24hTimeline(
    valuations: ValuationDetail[],
    seriesMap: Record<string, IntradaySeries>,
    displayCurrency: CurrencyCode,
    options: {
      includeCash?: boolean;
      nowMs?: number;
    } = {}
  ): Portfolio24hTimeline {
    const includeCash = options.includeCash ?? true;
    const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);

    const securityValuations = valuations.filter(
      (v) => v.holding.assetClass !== 'CASH' && v.quantity > 0
    );
    const cashValuations = valuations.filter((v) => v.holding.assetClass === 'CASH');
    const cashValueTarget = cashValuations.reduce((sum, v) => sum + v.marketValueTarget, 0);
    const activeCash = includeCash ? cashValueTarget : 0;

    if (securityValuations.length === 0 && activeCash <= 0) {
      return {
        points: [],
        contributions: [],
        startValue: 0,
        endValue: 0,
        highValue: 0,
        lowValue: 0,
        changeValue: 0,
        changePercent: 0,
        windowStartSec: nowSec - WINDOW_SEC,
        windowEndSec: nowSec,
        isWeekendFallback: false,
      };
    }

    // Prepare clean sorted candles per valuation
    const candlesByHolding = new Map<string, CleanCandle[]>();
    let latestCandleSec = 0;

    for (const v of securityValuations) {
      const series = seriesMap[v.holding.normalizedTicker] || seriesMap[v.holding.rawTicker];
      const candles = extractCleanCandles(series);
      candlesByHolding.set(v.holding.id, candles);
      if (candles.length > 0) {
        const lastT = candles[candles.length - 1].t;
        if (lastT > latestCandleSec) {
          latestCandleSec = lastT;
        }
      }
    }

    // Determine 24h window; fall back to latest active trading window on weekends/holidays
    const nowAligned = Math.floor(nowSec / STEP_SEC) * STEP_SEC;
    const hasRecentData = latestCandleSec >= nowAligned - WINDOW_SEC;
    const isWeekendFallback = latestCandleSec > 0 && !hasRecentData;

    const windowEndSec = isWeekendFallback
      ? Math.ceil(latestCandleSec / STEP_SEC) * STEP_SEC
      : nowAligned;
    const windowStartSec = windowEndSec - WINDOW_SEC;

    const grid: number[] = [];
    for (let ts = windowStartSec; ts <= windowEndSec; ts += STEP_SEC) {
      grid.push(ts);
    }

    const securitiesTotals = new Array<number>(grid.length).fill(0);
    const contributions: HoldingIntradayContribution[] = [];

    for (const v of securityValuations) {
      const { holding, quantity } = v;
      const fxRate = CurrencyService.getRate(holding.instrumentCurrency, displayCurrency);
      const series = seriesMap[holding.normalizedTicker] || seriesMap[holding.rawTicker];
      const candles = candlesByHolding.get(holding.id) || [];

      // Seed initial price prior to windowStartSec
      let ptr = 0;
      let lastPrice =
        holding.previousClosePrice && holding.previousClosePrice > 0
          ? holding.previousClosePrice
          : series?.previousClose && series.previousClose > 0
          ? series.previousClose
          : holding.currentPrice;

      while (ptr < candles.length && candles[ptr].t <= windowStartSec) {
        lastPrice = candles[ptr].p;
        ptr++;
      }

      const holdingPoints: HoldingIntradayPoint[] = [];
      const startPriceNative = lastPrice;
      const startValueTarget = quantity * startPriceNative * fxRate;

      for (let i = 0; i < grid.length; i++) {
        const ts = grid[i];
        while (ptr < candles.length && candles[ptr].t <= ts) {
          lastPrice = candles[ptr].p;
          ptr++;
        }

        const valueTarget = quantity * lastPrice * fxRate;
        securitiesTotals[i] += valueTarget;

        const deltaValue = valueTarget - startValueTarget;
        const deltaPercent = startValueTarget > 0 ? (deltaValue / startValueTarget) * 100 : 0;

        holdingPoints.push({
          timestamp: ts,
          label: formatTimeLabel(ts),
          priceNative: lastPrice,
          valueTarget,
          deltaValue,
          deltaPercent,
        });
      }

      const lastPoint = holdingPoints[holdingPoints.length - 1];
      const endValueTarget = lastPoint ? lastPoint.valueTarget : startValueTarget;
      const endPriceNative = lastPoint ? lastPoint.priceNative : startPriceNative;
      const changeTarget = endValueTarget - startValueTarget;
      const changePercent = startValueTarget > 0 ? (changeTarget / startValueTarget) * 100 : 0;

      contributions.push({
        holdingId: holding.id,
        ticker: holding.normalizedTicker,
        name: holding.name,
        instrumentCurrency: holding.instrumentCurrency,
        quantity,
        startValueTarget,
        endValueTarget,
        changeTarget,
        changePercent,
        startPriceNative,
        endPriceNative,
        points: holdingPoints,
      });
    }

    // Sort drill-down contributions by largest absolute impact in displayCurrency
    contributions.sort((a, b) => Math.abs(b.changeTarget) - Math.abs(a.changeTarget));

    const startValue = (securitiesTotals[0] || 0) + activeCash;
    let highValue = -Infinity;
    let lowValue = Infinity;

    const points: PortfolioIntradayPoint[] = grid.map((ts, idx) => {
      const securitiesValue = securitiesTotals[idx];
      const portfolioValue = securitiesValue + activeCash;
      if (portfolioValue > highValue) highValue = portfolioValue;
      if (portfolioValue < lowValue) lowValue = portfolioValue;

      const deltaValue = portfolioValue - startValue;
      const deltaPercent = startValue > 0 ? (deltaValue / startValue) * 100 : 0;

      return {
        timestamp: ts,
        label: formatTimeLabel(ts),
        portfolioValue,
        securitiesValue,
        cashValue: activeCash,
        deltaValue,
        deltaPercent,
      };
    });

    const endValue = points.length > 0 ? points[points.length - 1].portfolioValue : 0;
    const changeValue = endValue - startValue;
    const changePercent = startValue > 0 ? (changeValue / startValue) * 100 : 0;

    return {
      points,
      contributions,
      startValue,
      endValue,
      highValue: Number.isFinite(highValue) ? highValue : 0,
      lowValue: Number.isFinite(lowValue) ? lowValue : 0,
      changeValue,
      changePercent,
      windowStartSec,
      windowEndSec,
      isWeekendFallback,
    };
  }

  static formatTooltipTimestamp(unixSec: number): string {
    return formatTimeLabel(unixSec, true);
  }
}
