import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Clock,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  HoldingIntradayContribution,
  IntradaySeries,
  PortfolioIntradayPoint,
  ValuationDetail,
} from '@/types/portfolio';
import { MarketPriceService } from '@/lib/services/marketPriceService';
import { IntradayPortfolioService } from '@/lib/services/intradayPortfolioService';
import { useCurrencyStore } from '@/lib/stores/useCurrencyStore';
import { useAuthStore } from '@/lib/stores/useAuthStore';
import { useAutoWidth } from '@/lib/hooks/useAutoWidth';
import { MoneyDisplay } from '@/components/common/MoneyDisplay';
import { DeltaBadge } from '@/components/common/DeltaBadge';

interface Portfolio24hChartProps {
  valuations: ValuationDetail[];
}

function formatCompactAxis(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(0)}k`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toFixed(0);
}

export const Portfolio24hChart: React.FC<Portfolio24hChartProps> = ({ valuations }) => {
  const displayCurrency = useCurrencyStore((s) => s.displayCurrency);
  const formatCurrency = useCurrencyStore((s) => s.formatCurrency);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const [seriesMap, setSeriesMap] = useState<Record<string, IntradaySeries>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);
  const [includeCash, setIncludeCash] = useState(true);
  const [selectedHoldingId, setSelectedHoldingId] = useState<string | null>(null);

  const { containerRef, width: chartWidth } = useAutoWidth(600);

  const securityTickers = useMemo(() => {
    const tickers = valuations
      .filter((v) => v.holding.assetClass !== 'CASH' && v.quantity > 0)
      .map((v) => v.holding.normalizedTicker);
    return Array.from(new Set(tickers)).sort();
  }, [valuations]);

  const tickersKey = securityTickers.join(',');

  const loadIntraday = useCallback(async () => {
    if (!isAuthenticated || securityTickers.length === 0) return;
    setIsLoading(true);
    try {
      const data = await MarketPriceService.fetchIntradayHistory(securityTickers, '5d', '15m');
      if (Object.keys(data).length > 0) {
        setSeriesMap(data);
        setLastFetchedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      }
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated, tickersKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadIntraday();
  }, [loadIntraday]);

  const timeline = useMemo(() => {
    return IntradayPortfolioService.build24hTimeline(valuations, seriesMap, displayCurrency, {
      includeCash,
    });
  }, [valuations, seriesMap, displayCurrency, includeCash]);

  const drilledHolding: HoldingIntradayContribution | null = useMemo(() => {
    if (!selectedHoldingId) return null;
    return timeline.contributions.find((c) => c.holdingId === selectedHoldingId) || null;
  }, [selectedHoldingId, timeline.contributions]);

  // Clear drill-down if the holding is filtered out
  useEffect(() => {
    if (selectedHoldingId && !drilledHolding) {
      setSelectedHoldingId(null);
    }
  }, [selectedHoldingId, drilledHolding]);

  if (valuations.length === 0 || timeline.points.length === 0) {
    return null;
  }

  const activeEndValue = drilledHolding ? drilledHolding.endValueTarget : timeline.endValue;
  const activeStartValue = drilledHolding ? drilledHolding.startValueTarget : timeline.startValue;
  const activeChangeValue = drilledHolding ? drilledHolding.changeTarget : timeline.changeValue;
  const activeChangePercent = drilledHolding ? drilledHolding.changePercent : timeline.changePercent;
  const isPositive = activeChangeValue >= 0;

  const strokeColor = isPositive ? '#10B981' : '#F43F5E';
  const gradientId = isPositive ? 'portfolio24hPosGrad' : 'portfolio24hNegGrad';

  const chartData = drilledHolding
    ? drilledHolding.points.map((p) => ({
        timestamp: p.timestamp,
        label: p.label,
        value: p.valueTarget,
        deltaValue: p.deltaValue,
        deltaPercent: p.deltaPercent,
        priceNative: p.priceNative,
      }))
    : timeline.points.map((p: PortfolioIntradayPoint) => ({
        timestamp: p.timestamp,
        label: p.label,
        value: p.portfolioValue,
        deltaValue: p.deltaValue,
        deltaPercent: p.deltaPercent,
        securitiesValue: p.securitiesValue,
        cashValue: p.cashValue,
      }));

  return (
    <div className="bg-[#0F1420] border border-slate-800/90 rounded-2xl p-6 shadow-xl flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
              <Activity className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-100 tracking-tight">
              {drilledHolding
                ? `24h detail pozice: ${drilledHolding.ticker}`
                : 'Vývoj hodnoty portfolia za posledních 24 hodin'}
            </h3>
            {timeline.isWeekendFallback && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-300 border border-amber-500/20">
                <Clock className="w-3 h-3" />
                Poslední obchodní seance
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {drilledHolding
              ? `${drilledHolding.name} (${drilledHolding.quantity} ks • ${formatCurrency(
                  drilledHolding.endPriceNative,
                  drilledHolding.instrumentCurrency
                )}/ks)`
              : 'Intradenní 15m data z Yahoo Finance se sjednocením napříč burzami. Kliknutím na pozici vpravo zobrazíte její 24h detail.'}
          </p>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {drilledHolding && (
            <button
              type="button"
              onClick={() => setSelectedHoldingId(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-all shadow-md shadow-indigo-600/25"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Zpět na celé portfolio
            </button>
          )}

          {!drilledHolding && (
            <div className="flex items-center p-1 rounded-xl bg-slate-900 border border-slate-800 text-xs font-medium">
              <button
                type="button"
                onClick={() => setIncludeCash(true)}
                className={`px-2.5 py-1 rounded-lg transition-all ${
                  includeCash
                    ? 'bg-indigo-600 text-white font-semibold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Celkové NAV
              </button>
              <button
                type="button"
                onClick={() => setIncludeCash(false)}
                className={`px-2.5 py-1 rounded-lg transition-all ${
                  !includeCash
                    ? 'bg-indigo-600 text-white font-semibold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Pouze investice
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={loadIntraday}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-300 transition-all disabled:opacity-50"
            title="Obnovit 24h intradenní data"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-indigo-400 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isLoading ? 'Načítám...' : lastFetchedAt ? `Obnoveno ${lastFetchedAt}` : 'Obnovit'}</span>
          </button>
        </div>
      </div>

      {/* Main Content Grid: Chart (Left) + Drill-down Contributors (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: 24h Area Chart */}
        <div className="lg:col-span-7 flex flex-col justify-between p-4 rounded-xl bg-slate-900/50 border border-slate-800/80">
          <div className="flex flex-wrap items-baseline justify-between gap-3 mb-4">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold block">
                {drilledHolding ? `Hodnota pozice (${displayCurrency})` : 'Aktuální hodnota'}
              </span>
              <div className="flex items-center gap-2.5 mt-0.5 flex-wrap">
                <MoneyDisplay
                  amount={activeEndValue}
                  className="text-2xl sm:text-3xl font-bold text-slate-100 tracking-tight"
                />
                <DeltaBadge valuePercent={activeChangePercent} />
                <span
                  className={`text-xs font-semibold inline-flex items-center gap-1 ${
                    isPositive ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {isPositive ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                  <MoneyDisplay amount={activeChangeValue} showSign />
                </span>
              </div>
            </div>

            {!drilledHolding && (
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                <div>
                  <span className="text-slate-500 block">24h Min</span>
                  <MoneyDisplay amount={timeline.lowValue} className="font-semibold text-slate-300" />
                </div>
                <div className="h-6 w-px bg-slate-800" />
                <div>
                  <span className="text-slate-500 block">24h Max</span>
                  <MoneyDisplay amount={timeline.highValue} className="font-semibold text-slate-300" />
                </div>
              </div>
            )}
          </div>

          <div ref={containerRef} className="h-[220px] w-full min-h-[220px] relative overflow-hidden min-w-0">
            <AreaChart
              width={chartWidth}
              height={220}
              data={chartData}
              margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={strokeColor} stopOpacity={0.38} />
                  <stop offset="95%" stopColor={strokeColor} stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="label"
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                minTickGap={28}
              />
              <YAxis
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                domain={['auto', 'auto']}
                tickFormatter={formatCompactAxis}
              />
              <ReferenceLine
                y={activeStartValue}
                stroke="#475569"
                strokeDasharray="3 3"
                strokeOpacity={0.7}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || !payload.length) return null;
                  const point = payload[0].payload as (typeof chartData)[0];
                  const pointPositive = point.deltaValue >= 0;
                  return (
                    <div className="p-3 rounded-xl bg-slate-900/95 border border-slate-700/80 text-xs shadow-xl backdrop-blur-md">
                      <span className="font-semibold text-slate-200 block mb-1.5 font-mono">
                        {IntradayPortfolioService.formatTooltipTimestamp(point.timestamp)}
                      </span>
                      <div className="flex items-center justify-between gap-4 text-slate-100">
                        <span>{drilledHolding ? 'Hodnota pozice:' : 'Hodnota:'}</span>
                        <MoneyDisplay amount={point.value} className="font-bold" />
                      </div>
                      {drilledHolding && 'priceNative' in point && (
                        <div className="flex items-center justify-between gap-4 text-slate-400 mt-0.5">
                          <span>Cena / ks:</span>
                          <span className="font-mono text-slate-200">
                            {formatCurrency(point.priceNative, drilledHolding.instrumentCurrency)}
                          </span>
                        </div>
                      )}
                      <div
                        className={`flex items-center justify-between gap-4 font-semibold mt-1 pt-1 border-t border-slate-800 ${
                          pointPositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        <span>Změna (24h):</span>
                        <span>
                          {pointPositive ? '+' : ''}
                          {formatCurrency(point.deltaValue, displayCurrency)} ({pointPositive ? '+' : ''}
                          {point.deltaPercent.toFixed(2)} %)
                        </span>
                      </div>
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="value"
                stroke={strokeColor}
                strokeWidth={2}
                fillOpacity={1}
                fill={`url(#${gradientId})`}
                isAnimationActive={false}
              />
            </AreaChart>
          </div>
        </div>

        {/* Right: 24h Holdings Drill-Down */}
        <div className="lg:col-span-5 p-4 rounded-xl bg-slate-900/40 border border-slate-800/80 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-bold text-slate-200">
                24h příspěvek pozic (Drill-down)
              </span>
              <span className="text-[10px] text-slate-500 font-mono">
                {timeline.contributions.length} titulů
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mb-3">
              Kliknutím na libovolnou pozici zobrazíte její intradenní křivku za posledních 24h.
            </p>

            <div className="flex flex-col gap-1.5 max-h-[245px] overflow-y-auto pr-1">
              {timeline.contributions.map((c) => {
                const isSelected = c.holdingId === selectedHoldingId;
                const pos = c.changeTarget >= 0;
                return (
                  <button
                    key={c.holdingId}
                    type="button"
                    onClick={() => setSelectedHoldingId(isSelected ? null : c.holdingId)}
                    className={`w-full text-left p-2.5 rounded-xl border transition-all flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-indigo-500/15 border-indigo-500/50 shadow-sm'
                        : 'bg-slate-900/80 border-slate-800/80 hover:border-slate-700 hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-xs text-slate-100 truncate">
                          {c.ticker}
                        </span>
                        <span
                          className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            pos
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : 'bg-rose-500/10 text-rose-400'
                          }`}
                        >
                          {pos ? '+' : ''}
                          {c.changePercent.toFixed(2)} %
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 truncate block mt-0.5">
                        {c.name}
                      </span>
                    </div>

                    <div className="text-right shrink-0">
                      <span
                        className={`text-xs font-semibold block ${
                          pos ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pos ? '+' : ''}
                        {formatCurrency(c.changeTarget, displayCurrency)}
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        {formatCurrency(c.endValueTarget, displayCurrency)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
