import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bot,
  CheckCircle2,
  Clock,
  Sparkles,
  Trash2,
  XCircle,
  AlertTriangle,
  TrendingUp,
  Scale,
  Copy,
  Check,
} from 'lucide-react';
import { db } from '@/lib/db';
import { ServerSyncService } from '@/lib/services/serverSyncService';
import { usePortfolioStore } from '@/lib/stores/usePortfolioStore';
import { useCurrencyStore } from '@/lib/stores/useCurrencyStore';
import { TaxTimeTestService } from '@/lib/services/taxTimeTestService';
import type {
  AnalystRecommendation,
  RecommendationAction,
  RecommendationStatus,
} from '@/types/recommendation';

const ACTION_BADGE: Record<RecommendationAction, { label: string; cls: string }> = {
  BUY_MORE: {
    label: 'BUY MORE',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  HOLD: {
    label: 'HOLD',
    cls: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
  },
  TRIM: {
    label: 'TRIM',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  REBALANCE: {
    label: 'REBALANCE',
    cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  TAX_HARVEST: {
    label: 'TAX HARVEST',
    cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  RISK_ALERT: {
    label: 'RISK ALERT',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
  THESIS_NOTE: {
    label: 'THESIS NOTE',
    cls: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  },
};

export const AnalystInsightsPanel: React.FC = () => {
  const activeProfileId = usePortfolioStore((s) => s.activeProfileId);
  const holdings = usePortfolioStore((s) => s.holdings);
  const lots = usePortfolioStore((s) => s.lots);
  const getValuations = usePortfolioStore((s) => s.getValuations);
  const getSummary = usePortfolioStore((s) => s.getSummary);
  const displayCurrency = useCurrencyStore((s) => s.displayCurrency);

  const [statusFilter, setStatusFilter] = useState<'ALL' | RecommendationStatus>('OPEN');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const allRecommendations = useLiveQuery(() => db.recommendations.toArray(), [], []);

  const filteredRecommendations = useMemo(() => {
    let list = [...(allRecommendations || [])];
    if (activeProfileId !== 'consolidated') {
      list = list.filter((r) => r.profileId === activeProfileId);
    }
    if (statusFilter !== 'ALL') {
      list = list.filter((r) => r.status === statusFilter);
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [allRecommendations, activeProfileId, statusFilter]);

  const valuations = getValuations(displayCurrency);
  const summary = getSummary(displayCurrency);

  const taxSummary = useMemo(() => {
    const buyLots = lots.filter((l) => l.type !== 'SELL' && l.quantity > 0);
    const valByHolding = new Map(valuations.map((v) => [v.holding.id, v]));
    let exemptValue = 0;
    let totalValue = 0;
    let exemptLotsCount = 0;

    for (const lot of buyLots) {
      const val = valByHolding.get(lot.holdingId);
      const lotValue = val && val.quantity > 0 ? (lot.quantity / val.quantity) * val.marketValueTarget : 0;
      totalValue += lotValue;
      if (TaxTimeTestService.isLotExempt(lot.openDateUtc)) {
        exemptLotsCount += 1;
        exemptValue += lotValue;
      }
    }

    return {
      exemptPct: totalValue > 0 ? Math.round((exemptValue / totalValue) * 1000) / 10 : 0,
      exemptLotsCount,
      totalLotsCount: buyLots.length,
    };
  }, [lots, valuations]);

  const updateStatus = async (rec: AnalystRecommendation, status: RecommendationStatus) => {
    await db.recommendations.put({
      ...rec,
      status,
      updatedAt: new Date().toISOString(),
    });
    ServerSyncService.pushToBackend().catch(console.warn);
  };

  const deleteRecommendation = async (id: string) => {
    await db.recommendations.delete(id);
    ServerSyncService.pushToBackend().catch(console.warn);
  };

  const handleCopyPrompt = async () => {
    const prompt = [
      'Analyze my portfolio using the Portfolio Tracker MCP tools:',
      '1. Call `analyze_portfolio_health` to inspect weights, HHI concentration, FX exposure, and Czech 3-year tax time-test status.',
      '2. Identify concentration/overlap risks, tax-exempt rebalancing opportunities, or long-term compounding gaps.',
      '3. Save 2-4 concrete, actionable recommendations to the database via `save_recommendation`.',
    ].join('\n');
    await navigator.clipboard?.writeText(prompt);
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white tracking-tight">
                AI Analytik & Doporučení
              </h2>
              <p className="text-xs text-slate-400">
                Doporučení uložená přes externí API nebo MCP agenta + diagnostika portfolia
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyPrompt}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 text-xs font-semibold transition-all self-start"
        >
          {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedPrompt ? 'Prompt zkopírován' : 'Zkopírovat MCP prompt pro analytika'}</span>
        </button>
      </div>

      {/* Quick Senior Analyst Diagnostics Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl bg-[#111622] border border-slate-800/80">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
            <span>Koncentrace (HHI / Top 1)</span>
            <AlertTriangle className={`w-4 h-4 ${summary.top1Concentration > 25 ? 'text-amber-400' : 'text-emerald-400'}`} />
          </div>
          <div className="text-lg font-bold text-white font-mono">
            {summary.hhi.toFixed(3)} <span className="text-xs text-slate-400 font-normal">({summary.effectiveHoldingsCount.toFixed(1)} ef. pozic)</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Největší pozice: <span className="text-slate-200 font-semibold">{summary.top1Concentration.toFixed(1)}%</span> · Top 5: <span className="text-slate-200 font-semibold">{summary.top5Concentration.toFixed(1)}%</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#111622] border border-slate-800/80">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
            <span>Časový test (3 roky CZ)</span>
            <Scale className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-lg font-bold text-white font-mono">
            {taxSummary.exemptPct.toFixed(1)}% <span className="text-xs text-slate-400 font-normal">hodnoty osvobozeno</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {taxSummary.exemptLotsCount} z {taxSummary.totalLotsCount} lotů splňuje 3letý test
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#111622] border border-slate-800/80">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
            <span>Otevřená doporučení</span>
            <TrendingUp className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-lg font-bold text-white font-mono">
            {(allRecommendations || []).filter((r) => r.status === 'OPEN').length}
            <span className="text-xs text-slate-400 font-normal"> / {(allRecommendations || []).length} celkem</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Sledováno {holdings.length} pozic napříč účty
          </div>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        {(['OPEN', 'ACKNOWLEDGED', 'APPLIED', 'DISMISSED', 'ALL'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStatusFilter(tab)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
              statusFilter === tab
                ? 'bg-indigo-600/25 border-indigo-500/40 text-indigo-200'
                : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Recommendations List */}
      {filteredRecommendations.length === 0 ? (
        <div className="p-10 rounded-3xl bg-[#111622] border border-slate-800/80 text-center">
          <Sparkles className="w-8 h-8 text-indigo-400/70 mx-auto mb-3" />
          <h3 className="text-sm font-semibold text-white mb-1">
            Zatím žádná doporučení ve filtru "{statusFilter}"
          </h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Vygenerujte si API klíč v sekci <span className="text-slate-200 font-medium">Účet & Redis synchronizace</span> a připojte AI asistenta přes <code className="text-indigo-300">/api/mcp</code> nebo REST API <code className="text-indigo-300">/api/v1/recommendations</code>.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {filteredRecommendations.map((rec) => {
            const badge = ACTION_BADGE[rec.action] || ACTION_BADGE.THESIS_NOTE;
            return (
              <div
                key={rec.id}
                className="p-5 rounded-2xl bg-[#111622] border border-slate-800/90 flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${badge.cls}`}>
                      {badge.label}
                    </span>
                    {rec.ticker && (
                      <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-slate-100 font-mono text-xs font-semibold">
                        {rec.ticker}
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-slate-400">
                      {rec.confidence} · {rec.horizon}
                      {typeof rec.targetWeightPct === 'number' ? ` · Cíl ${rec.targetWeightPct}%` : ''}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                    <span>{rec.source}</span>
                    <span>·</span>
                    <span>{new Date(rec.createdAt).toLocaleDateString('cs-CZ')}</span>
                  </div>
                </div>

                <div>
                  <h4 className="text-sm font-bold text-white mb-1">{rec.title}</h4>
                  <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                    {rec.rationale}
                  </p>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-800/70 flex-wrap gap-2">
                  <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Stav: <span className="text-slate-200 font-semibold">{rec.status}</span>
                  </span>

                  <div className="flex items-center gap-2">
                    {rec.status === 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => updateStatus(rec, 'ACKNOWLEDGED')}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-colors"
                      >
                        Vzít na vědomí
                      </button>
                    )}
                    {rec.status !== 'APPLIED' && (
                      <button
                        type="button"
                        onClick={() => updateStatus(rec, 'APPLIED')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-xs font-medium transition-colors"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Aplikováno
                      </button>
                    )}
                    {rec.status !== 'DISMISSED' && (
                      <button
                        type="button"
                        onClick={() => updateStatus(rec, 'DISMISSED')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-xs font-medium transition-colors"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Zamítnout
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => deleteRecommendation(rec.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                      title="Smazat doporučení"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
