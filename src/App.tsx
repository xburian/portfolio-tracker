import React, { useCallback, useEffect, useState } from 'react';
import { usePortfolioStore } from '@/lib/stores/usePortfolioStore';
import { useCurrencyStore } from '@/lib/stores/useCurrencyStore';
import { usePreferencesStore } from '@/lib/stores/usePreferencesStore';
import {
  ACTIVE_PROFILE_KEY,
  LAST_AUTH_USER_KEY,
  useAuthStore,
  UserPublic,
} from '@/lib/stores/useAuthStore';
import { useBudgetStore } from '@/lib/stores/useBudgetStore';
import { clearAllTablesForSessionReset } from '@/lib/db';
import { ServerSyncService } from '@/lib/services/serverSyncService';
import { Sidebar } from '@/components/layout/Sidebar';
import { MobileHeader } from '@/components/layout/MobileHeader';
import { AuthPage } from '@/components/auth/AuthPage';
import { MetricDeck } from '@/components/dashboard/MetricDeck';
import { PerformanceMetricsCard } from '@/components/dashboard/PerformanceMetricsCard';
import { DonutAllocation } from '@/components/dashboard/DonutAllocation';
import { DailyChangeDeck } from '@/components/dashboard/DailyChangeDeck';
import { Portfolio24hChart } from '@/components/dashboard/Portfolio24hChart';
import { FIREStatusBar } from '@/components/dashboard/FIREStatusBar';
import { QuickFilterBar } from '@/components/dashboard/QuickFilterBar';
import { HoldingsTable } from '@/components/holdings/HoldingsTable';
import { AllocationBreakdown } from '@/components/breakdown/AllocationBreakdown';
import { ClusterManagerDrawer } from '@/components/clusters/ClusterManagerDrawer';
import { ProjectionSimulator } from '@/components/projection/ProjectionSimulator';
import { BudgetPlanner } from '@/components/budget/BudgetPlanner';
import { DividendsView } from '@/components/dividends/DividendsView';
import { ImportModal } from '@/components/import/ImportModal';
import { CashManagerModal } from '@/components/cash/CashManagerModal';
import { SmartDCARebalancerModal } from '@/components/rebalance/SmartDCARebalancerModal';
import { CzechTaxAssistantView } from '@/components/tax/CzechTaxAssistantView';
import { AnalystInsightsPanel } from '@/components/insights/AnalystInsightsPanel';
import { Upload, Sparkles, PieChart, ShieldCheck, RotateCcw, AlertTriangle } from 'lucide-react';

let inFlightBootstrapEpoch: number | null = null;
let inFlightBootstrapPromise: Promise<string | null> | null = null;

export function resetAppBootstrapForTests(): void {
  inFlightBootstrapEpoch = null;
  inFlightBootstrapPromise = null;
}

async function runUserSessionBootstrap(user: UserPublic, epoch: number): Promise<string | null> {
  if (inFlightBootstrapPromise && inFlightBootstrapEpoch === epoch) {
    return inFlightBootstrapPromise;
  }

  inFlightBootstrapEpoch = epoch;
  inFlightBootstrapPromise = (async () => {
    // Isolate local IndexedDB when switching accounts in the same browser
    const previousUserId =
      typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_AUTH_USER_KEY) : null;
    if (previousUserId !== user.id) {
      await clearAllTablesForSessionReset();
      usePortfolioStore.getState().resetStore();
      useBudgetStore.getState().resetStore();
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(ACTIVE_PROFILE_KEY);
        localStorage.setItem(LAST_AUTH_USER_KEY, user.id);
      }
    }

    const pullResult = await ServerSyncService.pullFromBackend();
    if (pullResult.status === 'error') {
      useAuthStore.getState().setSyncBlocked(true);
      useAuthStore.getState().setSyncState('error', pullResult.error);
      return pullResult.error;
    }

    useAuthStore.getState().setSyncBlocked(false);
    await usePortfolioStore.getState().initFromDb(user);
    await useCurrencyStore.getState().updateRates();
    return null;
  })().finally(() => {
    inFlightBootstrapPromise = null;
  });

  return inFlightBootstrapPromise;
}

const PORTFOLIO_EMPTY_STATE_TABS = new Set(['dashboard', 'holdings', 'breakdown', 'clusters']);

export const App: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isAuthInitialized = useAuthStore((s) => s.isAuthInitialized);
  const user = useAuthStore((s) => s.user);
  const authSessionEpoch = useAuthStore((s) => s.authSessionEpoch);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const lastSyncError = useAuthStore((s) => s.lastSyncError);
  const syncBlocked = useAuthStore((s) => s.syncBlocked);
  const sampleFilesAvailable = useAuthStore((s) => s.sampleFilesAvailable);
  const storageStatus = useAuthStore((s) => s.storageStatus);
  const initAuth = useAuthStore((s) => s.initAuth);

  const isLoading = usePortfolioStore((s) => s.isLoading);
  const holdings = usePortfolioStore((s) => s.holdings);
  const getValuations = usePortfolioStore((s) => s.getValuations);
  const getSummary = usePortfolioStore((s) => s.getSummary);
  const resetAndReloadSampleFiles = usePortfolioStore((s) => s.resetAndReloadSampleFiles);
  const loadTestData = usePortfolioStore((s) => s.loadTestData);

  const displayCurrency = useCurrencyStore((s) => s.displayCurrency);
  useCurrencyStore((s) => s.rates);
  const activeTab = usePreferencesStore((s) => s.activeTab);

  const [importOpen, setImportOpen] = useState(false);
  const [cashModalOpen, setCashModalOpen] = useState(false);
  const [rebalancerOpen, setRebalancerOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isDemoLoading, setIsDemoLoading] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);

  useEffect(() => {
    initAuth();
  }, [initAuth]);

  const executeBootstrap = useCallback(async () => {
    if (!isAuthenticated || !user) return;
    setPullError(null);
    const err = await runUserSessionBootstrap(user, authSessionEpoch);
    if (err) {
      setPullError(err);
    }
  }, [isAuthenticated, user, authSessionEpoch]);

  useEffect(() => {
    if (isAuthenticated && user) {
      executeBootstrap();
    } else {
      setPullError(null);
    }
  }, [isAuthenticated, user, authSessionEpoch, executeBootstrap]);

  useEffect(() => {
    if (!isAuthenticated || !user) return;
    const handleSyncCheck = () => {
      if (document.visibilityState === 'visible') {
        ServerSyncService.checkAndPullIfRemoteNewer()
          .then((pulled) => {
            if (pulled) {
              usePortfolioStore.getState().initFromDb(user);
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('focus', handleSyncCheck);
    document.addEventListener('visibilitychange', handleSyncCheck);
    return () => {
      window.removeEventListener('focus', handleSyncCheck);
      document.removeEventListener('visibilitychange', handleSyncCheck);
    };
  }, [isAuthenticated, user]);

  // 1. Initial Session Hydration Spinner
  if (!isAuthInitialized) {
    return (
      <div className="min-h-screen bg-[#0B0E14] text-slate-100 flex flex-col items-center justify-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-indigo-600 to-cyan-500 p-[1.5px] shadow-lg shadow-indigo-500/20">
          <div className="w-full h-full bg-[#0B0E14] rounded-[14px] flex items-center justify-center">
            <PieChart className="w-6 h-6 text-indigo-400 animate-pulse" />
          </div>
        </div>
        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-500" />
        <p className="text-xs text-slate-400 font-mono">Ověřuji relaci...</p>
      </div>
    );
  }

  // 2. Dedicated Full-Page Login / Registration Gate
  if (!isAuthenticated) {
    return <AuthPage />;
  }

  const valuations = getValuations(displayCurrency);
  const summary = getSummary(displayCurrency);
  const showPortfolioEmptyState = holdings.length === 0 && PORTFOLIO_EMPTY_STATE_TABS.has(activeTab);

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100 flex flex-col lg:flex-row antialiased">
      <Sidebar
        onOpenImport={() => setImportOpen(true)}
        onOpenCash={() => setCashModalOpen(true)}
        onOpenRebalancer={() => setRebalancerOpen(true)}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <MobileHeader
          onOpenMenu={() => setMobileMenuOpen(true)}
          onOpenImport={() => setImportOpen(true)}
        />

        <main className="flex-1 min-w-0 max-w-[1720px] 2xl:max-w-[1920px] w-full mx-auto px-4 sm:px-6 lg:px-6 xl:px-8 2xl:px-10 py-6">
          {/* Blocking Pull Error Banner (prevents empty overwrite of Redis data) */}
          {(pullError || syncBlocked) && (
            <div
              role="alert"
              className="mb-6 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-rose-200"
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
                <div>
                  <strong className="block">Nepodařilo se načíst data z databáze</strong>
                  <span className="text-rose-300/80">
                    {pullError || lastSyncError || 'Zápisy jsou pozastaveny, aby nedošlo k přepsání dat.'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={executeBootstrap}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shrink-0"
              >
                Zkusit načíst znovu
              </button>
            </div>
          )}

          {/* Non-blocking Push Error Banner */}
          {!syncBlocked && syncStatus === 'error' && lastSyncError && (
            <div
              role="alert"
              className="mb-6 p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/35 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-amber-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Chyba synchronizace dat: {lastSyncError}</span>
              </div>
              <button
                type="button"
                onClick={() => ServerSyncService.pushToBackend(true)}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs shrink-0"
              >
                Zkusit uložit nyní
              </button>
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center min-h-[400px]">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500" />
            </div>
          ) : showPortfolioEmptyState ? (
            /* Empty State (portfolio views only) */
            <div className="max-w-2xl mx-auto my-12 glass-panel p-8 sm:p-12 rounded-3xl text-center border border-slate-800/80 shadow-2xl">
              <div className="w-16 h-16 rounded-3xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 mx-auto mb-5 shadow-lg shadow-indigo-500/10">
                <Upload className="w-8 h-8" />
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-100 tracking-tight">
                Vítejte v Portfolio Trackeru
              </h2>
              <p className="text-sm text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
                Nahrajte výpis z brokera (XTB .xlsx, Degiro, Interactive Brokers nebo Portu). Aplikace data přechroupe, seskupí a bezpečně uloží pod váš účet.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 my-8 text-left">
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800/80">
                  <Sparkles className="w-4 h-4 text-indigo-400 mb-2" />
                  <h4 className="text-xs font-semibold text-slate-200">Smart S&P 500</h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">Automatické shlukování stejných ETF napříč měnami</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800/80">
                  <PieChart className="w-4 h-4 text-cyan-400 mb-2" />
                  <h4 className="text-xs font-semibold text-slate-200">Rozpad aktiv</h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">Absolutně v Kč i v procentech s koláčovým grafem</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800/80">
                  <ShieldCheck className="w-4 h-4 text-emerald-400 mb-2" />
                  <h4 className="text-xs font-semibold text-slate-200">Časový test & FIRE</h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">3letý test (§ 4 ZDP), osvobození od daně a FIRE cíl</p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setImportOpen(true)}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm shadow-xl shadow-indigo-600/30 transition-all hover:scale-105 active:scale-95"
                >
                  <Upload className="w-4 h-4" />
                  <span>Nahrát výpis brokera</span>
                </button>

                {sampleFilesAvailable && (
                  <button
                    type="button"
                    onClick={async () => {
                      setIsDemoLoading(true);
                      try {
                        await resetAndReloadSampleFiles();
                      } catch (e) {
                        console.error(e);
                      } finally {
                        setIsDemoLoading(false);
                      }
                    }}
                    disabled={isDemoLoading}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 font-semibold text-sm transition-all hover:scale-105 active:scale-95"
                  >
                    <RotateCcw className={`w-4 h-4 text-indigo-400 ${isDemoLoading ? 'animate-spin' : ''}`} />
                    <span>{isDemoLoading ? 'Načítám...' : 'Načíst ukázkové výpisy'}</span>
                  </button>
                )}

                {(!sampleFilesAvailable ||
                  (storageStatus?.type !== 'upstash' && storageStatus?.type !== 'redis')) && (
                  <button
                    type="button"
                    onClick={async () => {
                      setIsDemoLoading(true);
                      try {
                        await loadTestData();
                      } catch (e) {
                        console.error(e);
                      } finally {
                        setIsDemoLoading(false);
                      }
                    }}
                    disabled={isDemoLoading}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 font-semibold text-sm transition-all hover:scale-105 active:scale-95"
                  >
                    <Sparkles className={`w-4 h-4 text-emerald-400 ${isDemoLoading ? 'animate-spin' : ''}`} />
                    <span>{isDemoLoading ? 'Generuji...' : 'Vytvořit testovací data'}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* Active Tabs */
            <div className="flex flex-col gap-6 min-w-0">
              {activeTab === 'dashboard' && (
                <>
                  <MetricDeck summary={summary} onOpenCashManager={() => setCashModalOpen(true)} />
                  <FIREStatusBar onOpenRebalancer={() => setRebalancerOpen(true)} />
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
                    <div className="xl:col-span-8 min-w-0">
                      <Portfolio24hChart valuations={valuations} />
                    </div>
                    <div className="xl:col-span-4 min-w-0">
                      <DonutAllocation valuations={valuations} />
                    </div>
                  </div>
                  <DailyChangeDeck />
                  <PerformanceMetricsCard valuations={valuations} />
                  <div className="flex flex-col gap-4 min-w-0">
                    <QuickFilterBar onOpenCashManager={() => setCashModalOpen(true)} />
                    <HoldingsTable valuations={valuations} />
                  </div>
                </>
              )}

              {activeTab === 'holdings' && (
                <div className="flex flex-col gap-4 min-w-0">
                  <QuickFilterBar onOpenCashManager={() => setCashModalOpen(true)} />
                  <HoldingsTable valuations={valuations} />
                </div>
              )}

              {activeTab === 'budget' && <BudgetPlanner />}

              {activeTab === 'dividends' && <DividendsView />}

              {activeTab === 'breakdown' && <AllocationBreakdown valuations={valuations} />}

              {activeTab === 'tax' && (
                <CzechTaxAssistantView onOpenImport={() => setImportOpen(true)} />
              )}

              {activeTab === 'clusters' && <ClusterManagerDrawer />}

              {activeTab === 'insights' && <AnalystInsightsPanel />}

              {activeTab === 'projection' && <ProjectionSimulator valuations={valuations} />}
            </div>
          )}
        </main>
      </div>

      <ImportModal open={importOpen} onOpenChange={setImportOpen} />
      <CashManagerModal open={cashModalOpen} onOpenChange={setCashModalOpen} />
      <SmartDCARebalancerModal
        open={rebalancerOpen}
        onOpenChange={setRebalancerOpen}
        valuations={valuations}
      />
    </div>
  );
};
