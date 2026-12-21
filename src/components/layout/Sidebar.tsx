import React, { useEffect, useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  LayoutDashboard,
  Layers,
  WalletCards,
  BadgePercent,
  TrendingUp,
  Scale,
  PieChart,
  Sparkles,
  Upload,
  Coins,
  Eye,
  EyeOff,
  Hash,
  RefreshCw,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Database,
  HardDrive,
  RotateCcw,
  Trash2,
  LogOut,
  X,
  Bot,
} from 'lucide-react';
import { ActiveTab, usePreferencesStore } from '@/lib/stores/usePreferencesStore';
import { usePortfolioStore } from '@/lib/stores/usePortfolioStore';
import { useAuthStore } from '@/lib/stores/useAuthStore';
import { ProfileSwitcher } from './ProfileSwitcher';
import { CurrencySelect } from '@/components/common/CurrencySelect';
import { AccountModal } from '@/components/auth/AccountModal';
import { LocalStorageExportModal } from '@/components/import/LocalStorageExportModal';

interface SidebarProps {
  onOpenImport: () => void;
  onOpenCash: () => void;
  onOpenRebalancer: () => void;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: React.FC<{ className?: string }>;
}

const MAIN_TABS: NavItem[] = [
  { id: 'dashboard', label: 'Přehled & Denní změny', icon: LayoutDashboard },
  { id: 'holdings', label: 'Pozice a akcie', icon: Layers },
  { id: 'budget', label: 'Rozpočet & Mzda', icon: WalletCards },
  { id: 'dividends', label: 'Dividendy', icon: BadgePercent },
  { id: 'projection', label: 'Predikce bohatství', icon: TrendingUp },
  { id: 'tax', label: 'Daně & Optimalizace', icon: Scale },
];

const TOOL_TABS: NavItem[] = [
  { id: 'insights', label: 'Analytik & MCP', icon: Bot },
  { id: 'breakdown', label: 'Vizuální rozpad', icon: PieChart },
  { id: 'clusters', label: 'Klastry & Pravidla', icon: Sparkles },
];

const SidebarTooltip: React.FC<{
  enabled: boolean;
  label: string;
  children: React.ReactElement;
}> = ({ enabled, label, children }) => {
  if (!enabled) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="right"
          sideOffset={10}
          className="z-50 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-medium text-slate-100 shadow-xl"
        >
          {label}
          <Tooltip.Arrow className="fill-slate-900" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
};

export const Sidebar: React.FC<SidebarProps> = ({
  onOpenImport,
  onOpenCash,
  onOpenRebalancer,
  mobileOpen = false,
  onMobileClose,
}) => {
  const activeTab = usePreferencesStore((s) => s.activeTab);
  const setActiveTab = usePreferencesStore((s) => s.setActiveTab);
  const privacyMode = usePreferencesStore((s) => s.privacyMode);
  const togglePrivacyMode = usePreferencesStore((s) => s.togglePrivacyMode);
  const roundWholeNumbers = usePreferencesStore((s) => s.roundWholeNumbers);
  const toggleRoundWholeNumbers = usePreferencesStore((s) => s.toggleRoundWholeNumbers);
  const sidebarCollapsed = usePreferencesStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = usePreferencesStore((s) => s.toggleSidebarCollapsed);

  const holdingsCount = usePortfolioStore((s) => s.holdings.length);
  const isRefreshingPrices = usePortfolioStore((s) => s.isRefreshingPrices);
  const lastPriceRefreshAt = usePortfolioStore((s) => s.lastPriceRefreshAt);
  const refreshLivePrices = usePortfolioStore((s) => s.refreshLivePrices);
  const compactDatabase = usePortfolioStore((s) => s.compactDatabase);
  const resetAndReloadSampleFiles = usePortfolioStore((s) => s.resetAndReloadSampleFiles);
  const loadTestData = usePortfolioStore((s) => s.loadTestData);
  const clearAllData = usePortfolioStore((s) => s.clearAllData);

  const user = useAuthStore((s) => s.user);
  const storageStatus = useAuthStore((s) => s.storageStatus);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const sampleFilesAvailable = useAuthStore((s) => s.sampleFilesAvailable);
  const logout = useAuthStore((s) => s.logout);

  const [accountOpen, setAccountOpen] = useState(false);
  const [localExportOpen, setLocalExportOpen] = useState(false);
  const [serviceMsg, setServiceMsg] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<'sample' | 'test' | 'clear' | null>(null);

  // Privacy hotkey 'P' (authenticated shell only, ignores inputs/modifiers)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key.toLowerCase() === 'p') {
        togglePrivacyMode();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePrivacyMode]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileOpen || !onMobileClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onMobileClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, onMobileClose]);

  const handleSelectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    onMobileClose?.();
  };

  const handleAction = (fn: () => void) => {
    fn();
    onMobileClose?.();
  };

  const handleCompact = async () => {
    try {
      const report = await compactDatabase();
      setServiceMsg(`Zkompaktováno (${report.prunedLotsCount} vyčerpaných lotů odstraněno)`);
      setTimeout(() => setServiceMsg(null), 4000);
    } catch (err: any) {
      setServiceMsg(err?.message || 'Kompaktace selhala');
    }
  };

  const isPersistentRedis = storageStatus?.type === 'upstash' || storageStatus?.type === 'redis';
  const storageShortLabel =
    storageStatus?.type === 'upstash'
      ? 'UPSTASH'
      : storageStatus?.type === 'redis'
        ? 'REDIS'
        : 'MEM';

  const renderSidebarBody = (isCompact: boolean, isMobileDrawer: boolean) => (
    <Tooltip.Provider delayDuration={150} skipDelayDuration={100}>
      <aside
        aria-label="Hlavní navigace"
        className={`flex flex-col h-full overflow-hidden bg-[#0D1117]/95 backdrop-blur-xl border-r border-slate-800/80 transition-[width] duration-200 ease-in-out ${
          isMobileDrawer ? 'w-72 max-w-[85vw]' : isCompact ? 'w-[72px]' : 'w-64'
        }`}
      >
        {/* 1. Brand & Collapse Toggle */}
        <div
          className={`p-3.5 border-b border-slate-800/70 flex items-center ${
            isCompact ? 'flex-col gap-2.5' : 'justify-between gap-2'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-cyan-500 p-[1.5px] shadow-md shadow-indigo-500/15 shrink-0">
              <div className="w-full h-full bg-[#0B0E14] rounded-[10px] flex items-center justify-center">
                <PieChart className="w-4.5 h-4.5 text-indigo-400" />
              </div>
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold text-white tracking-tight truncate">
                    Portfolio Tracker
                  </span>
                </div>
                <span className="text-[10px] text-slate-400 font-mono block truncate">
                  {holdingsCount > 0 ? `${holdingsCount} otevřených pozic` : 'PRO • FIRE'}
                </span>
              </div>
            )}
          </div>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onMobileClose}
              aria-label="Zavřít menu"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <SidebarTooltip
              enabled={isCompact}
              label={isCompact ? 'Rozbalit postranní panel' : 'Zkompaktovat postranní panel'}
            >
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                aria-label={isCompact ? 'Rozbalit panel' : 'Zkompaktovat panel'}
                aria-expanded={!isCompact}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors shrink-0"
              >
                {isCompact ? (
                  <PanelLeftOpen className="w-4 h-4" />
                ) : (
                  <PanelLeftClose className="w-4 h-4" />
                )}
              </button>
            </SidebarTooltip>
          )}
        </div>

        {/* 2. Profile Switcher & Primary Import CTA */}
        <div className="p-3 border-b border-slate-800/60 flex flex-col gap-2.5">
          <ProfileSwitcher compact={isCompact} />

          <SidebarTooltip enabled={isCompact} label="Nahrát výpis brokera">
            <button
              type="button"
              onClick={() => handleAction(onOpenImport)}
              aria-label="Nahrát výpis"
              className={`flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/25 transition-all ${
                isCompact ? 'w-10 h-10 mx-auto' : 'w-full px-3 py-2.5'
              }`}
            >
              <Upload className="w-4 h-4 shrink-0" />
              {!isCompact && <span className="truncate">Nahrát výpis</span>}
            </button>
          </SidebarTooltip>
        </div>

        {/* 3. Scrollable Navigation & Controls */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 py-3 flex flex-col gap-4">
          {/* Hlavní sekce */}
          <div className="flex flex-col gap-1">
            {!isCompact && (
              <span className="px-2.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-500">
                Hlavní
              </span>
            )}
            {MAIN_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <SidebarTooltip key={tab.id} enabled={isCompact} label={tab.label}>
                  <button
                    type="button"
                    onClick={() => handleSelectTab(tab.id)}
                    aria-label={tab.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex items-center rounded-xl text-xs font-medium transition-all ${
                      isCompact
                        ? 'w-10 h-10 mx-auto justify-center'
                        : 'w-full gap-2.5 px-2.5 py-2 text-left'
                    } ${
                      isActive
                        ? 'bg-indigo-600/15 text-indigo-300 border border-indigo-500/30 shadow-sm'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-indigo-400' : ''}`} />
                    {!isCompact && <span className="truncate">{tab.label}</span>}
                  </button>
                </SidebarTooltip>
              );
            })}
          </div>

          {/* Nástroje & Analýzy */}
          <div className="flex flex-col gap-1 pt-2 border-t border-slate-800/60">
            {!isCompact && (
              <span className="px-2.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-500">
                Nástroje & Analýzy
              </span>
            )}
            {TOOL_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <SidebarTooltip key={tab.id} enabled={isCompact} label={tab.label}>
                  <button
                    type="button"
                    onClick={() => handleSelectTab(tab.id)}
                    aria-label={tab.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex items-center rounded-xl text-xs font-medium transition-all ${
                      isCompact
                        ? 'w-10 h-10 mx-auto justify-center'
                        : 'w-full gap-2.5 px-2.5 py-2 text-left'
                    } ${
                      isActive
                        ? 'bg-indigo-600/15 text-indigo-300 border border-indigo-500/30 shadow-sm'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-indigo-400' : ''}`} />
                    {!isCompact && <span className="truncate">{tab.label}</span>}
                  </button>
                </SidebarTooltip>
              );
            })}

            <SidebarTooltip enabled={isCompact} label="Smart DCA Rebalancer">
              <button
                type="button"
                onClick={() => handleAction(onOpenRebalancer)}
                aria-label="Smart DCA Rebalancer"
                className={`flex items-center rounded-xl text-xs font-medium text-indigo-300 hover:bg-indigo-950/40 border border-transparent hover:border-indigo-500/30 transition-all ${
                  isCompact ? 'w-10 h-10 mx-auto justify-center' : 'w-full gap-2.5 px-2.5 py-2 text-left'
                }`}
              >
                <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
                {!isCompact && <span className="truncate">Smart DCA Rebalancer</span>}
              </button>
            </SidebarTooltip>

            <SidebarTooltip enabled={isCompact} label="Volná hotovost">
              <button
                type="button"
                onClick={() => handleAction(onOpenCash)}
                aria-label="Volná hotovost"
                className={`flex items-center rounded-xl text-xs font-medium text-emerald-300 hover:bg-emerald-950/30 border border-transparent hover:border-emerald-500/30 transition-all ${
                  isCompact ? 'w-10 h-10 mx-auto justify-center' : 'w-full gap-2.5 px-2.5 py-2 text-left'
                }`}
              >
                <Coins className="w-4 h-4 text-emerald-400 shrink-0" />
                {!isCompact && <span className="truncate">Volná hotovost</span>}
              </button>
            </SidebarTooltip>
          </div>

          {/* Zobrazení & Data */}
          <div className="flex flex-col gap-2 pt-2 border-t border-slate-800/60">
            {!isCompact && (
              <span className="px-2.5 text-[10px] font-mono uppercase tracking-wider text-slate-500">
                Zobrazení & Data
              </span>
            )}

            <div className={isCompact ? '' : 'px-1'}>
              <CurrencySelect compact={isCompact} />
            </div>

            <SidebarTooltip
              enabled={isCompact}
              label={`Soukromý režim (P): ${privacyMode ? 'Zapnuto' : 'Vypnuto'}`}
            >
              <button
                type="button"
                onClick={togglePrivacyMode}
                aria-label="Přepnout soukromý režim"
                aria-pressed={privacyMode}
                className={`flex items-center rounded-xl text-xs font-medium border transition-all ${
                  isCompact
                    ? 'w-10 h-10 mx-auto justify-center'
                    : 'w-full justify-between px-2.5 py-2'
                } ${
                  privacyMode
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {privacyMode ? (
                    <EyeOff className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <Eye className="w-4 h-4 shrink-0" />
                  )}
                  {!isCompact && <span className="truncate">{privacyMode ? 'Skryté částky' : 'Soukromý režim'}</span>}
                </span>
                {!isCompact && (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400 shrink-0">
                    P
                  </span>
                )}
              </button>
            </SidebarTooltip>

            <SidebarTooltip
              enabled={isCompact}
              label={`Zaokrouhlení na celá čísla: ${roundWholeNumbers ? 'Zapnuto' : 'Vypnuto'}`}
            >
              <button
                type="button"
                onClick={toggleRoundWholeNumbers}
                aria-label="Zaokrouhlit částky na celá čísla"
                aria-pressed={roundWholeNumbers}
                className={`flex items-center rounded-xl text-xs font-medium border transition-all ${
                  isCompact
                    ? 'w-10 h-10 mx-auto justify-center'
                    : 'w-full justify-between px-2.5 py-2'
                } ${
                  roundWholeNumbers
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Hash className={`w-4 h-4 shrink-0 ${roundWholeNumbers ? 'text-emerald-400' : ''}`} />
                  {!isCompact && <span>Celá čísla</span>}
                </span>
                {!isCompact && (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
                    {roundWholeNumbers ? 'ON' : 'OFF'}
                  </span>
                )}
              </button>
            </SidebarTooltip>

            {holdingsCount > 0 && (
              <SidebarTooltip
                enabled={isCompact}
                label={`Aktualizovat ceny${lastPriceRefreshAt ? ` (${lastPriceRefreshAt})` : ''}`}
              >
                <button
                  type="button"
                  onClick={() => refreshLivePrices()}
                  disabled={isRefreshingPrices}
                  aria-label="Aktualizovat živé ceny"
                  className={`flex items-center rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800/60 transition-all disabled:opacity-50 ${
                    isCompact ? 'w-10 h-10 mx-auto justify-center' : 'w-full justify-between px-2.5 py-2'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <RefreshCw
                      className={`w-4 h-4 text-indigo-400 shrink-0 ${
                        isRefreshingPrices ? 'animate-spin' : ''
                      }`}
                    />
                    {!isCompact && <span className="truncate">Živé ceny</span>}
                  </span>
                  {!isCompact && lastPriceRefreshAt && (
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {lastPriceRefreshAt}
                    </span>
                  )}
                </button>
              </SidebarTooltip>
            )}

            {/* Správa dat Dropdown */}
            <DropdownMenu.Root onOpenChange={(open) => { if (!open) setPendingAction(null); }}>
              <SidebarTooltip enabled={isCompact} label="Správa dat & Servis">
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Správa dat"
                    className={`flex items-center rounded-xl text-xs font-medium text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-all ${
                      isCompact ? 'w-10 h-10 mx-auto justify-center' : 'w-full gap-2.5 px-2.5 py-2 text-left'
                    }`}
                  >
                    <Settings2 className="w-4 h-4 shrink-0" />
                    {!isCompact && <span className="truncate">Správa dat</span>}
                  </button>
                </DropdownMenu.Trigger>
              </SidebarTooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  side="right"
                  align="end"
                  sideOffset={10}
                  className="z-50 w-56 rounded-2xl bg-slate-900 border border-slate-800 p-1.5 shadow-2xl backdrop-blur-xl"
                >
                  <DropdownMenu.Item
                    onClick={() => setLocalExportOpen(true)}
                    className="flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-emerald-300 hover:bg-emerald-950/30 cursor-pointer outline-none"
                  >
                    <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Lokální disk & Export (CSV/XLSX)</span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item
                    onClick={handleCompact}
                    className="flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-slate-300 hover:bg-slate-800 cursor-pointer outline-none"
                  >
                    <Database className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Zkompaktovat databázi</span>
                  </DropdownMenu.Item>

                  {sampleFilesAvailable && (
                    <DropdownMenu.Item
                      onSelect={async (e) => {
                        if (pendingAction !== 'sample') {
                          e.preventDefault();
                          setPendingAction('sample');
                          return;
                        }
                        setPendingAction(null);
                        await resetAndReloadSampleFiles();
                      }}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer outline-none ${
                        pendingAction === 'sample'
                          ? 'bg-amber-600/25 text-amber-200 font-semibold'
                          : 'text-amber-300 hover:bg-amber-950/30'
                      }`}
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                      <span>
                        {pendingAction === 'sample'
                          ? 'Klikněte znovu pro potvrzení'
                          : 'Načíst lokální demo výpisy'}
                      </span>
                    </DropdownMenu.Item>
                  )}

                  {(!isPersistentRedis || !sampleFilesAvailable) && (
                    <DropdownMenu.Item
                      onSelect={async (e) => {
                        if (holdingsCount > 0 && pendingAction !== 'test') {
                          e.preventDefault();
                          setPendingAction('test');
                          return;
                        }
                        setPendingAction(null);
                        const res = await loadTestData();
                        setServiceMsg(
                          `Vytvořena testovací data (${res.holdingsCount} pozic, ${res.accountsCount} účty)`
                        );
                        setTimeout(() => setServiceMsg(null), 4000);
                      }}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer outline-none ${
                        pendingAction === 'test'
                          ? 'bg-emerald-600/25 text-emerald-200 font-semibold'
                          : 'text-emerald-300 hover:bg-emerald-950/30'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      <span>
                        {pendingAction === 'test'
                          ? 'Nahradit data? Klikněte znovu'
                          : 'Vytvořit testovací data'}
                      </span>
                    </DropdownMenu.Item>
                  )}

                  {holdingsCount > 0 && (
                    <>
                      <DropdownMenu.Separator className="h-px bg-slate-800 my-1" />
                      <DropdownMenu.Item
                        onSelect={async (e) => {
                          if (pendingAction !== 'clear') {
                            e.preventDefault();
                            setPendingAction('clear');
                            return;
                          }
                          setPendingAction(null);
                          await clearAllData();
                        }}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer outline-none ${
                          pendingAction === 'clear'
                            ? 'bg-rose-600/30 text-rose-100 font-semibold'
                            : 'text-rose-300 hover:bg-rose-950/30'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                        <span>
                          {pendingAction === 'clear'
                            ? 'Opravdu smazat? Klikněte znovu'
                            : 'Vymazat data profilu'}
                        </span>
                      </DropdownMenu.Item>
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            {serviceMsg && !isCompact && (
              <div className="px-2.5 py-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-[10px] text-indigo-300 break-words">
                {serviceMsg}
              </div>
            )}
          </div>
        </div>

        {/* 4. Pinned Account & Redis Sync Footer */}
        <div className="mt-auto p-2.5 border-t border-slate-800/80 flex flex-col gap-1.5">
          <div className={`flex items-center ${isCompact ? 'flex-col gap-1.5' : 'gap-1.5'}`}>
            <SidebarTooltip
              enabled={isCompact}
              label={`${user?.name || 'Účet'} (${storageShortLabel === 'MEM' ? 'Dočasná paměť' : storageShortLabel}) • Nastavení účtu`}
            >
              <button
                type="button"
                onClick={() => setAccountOpen(true)}
                aria-label="Správa účtu a synchronizace"
                className={`flex items-center rounded-xl hover:bg-slate-800/70 transition-colors min-w-0 ${
                  isCompact ? 'w-10 h-10 justify-center' : 'flex-1 gap-2.5 p-1.5 text-left'
                }`}
              >
                <div className="relative shrink-0">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-600 to-cyan-500 flex items-center justify-center text-[11px] font-bold text-white">
                    {(user?.name || 'U').slice(0, 2).toUpperCase()}
                  </div>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#0D1117] ${
                      syncStatus === 'error'
                        ? 'bg-rose-500'
                        : isPersistentRedis
                          ? 'bg-emerald-500'
                          : 'bg-indigo-400'
                    }`}
                  />
                </div>
                {!isCompact && (
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-slate-200 truncate">
                        {user?.name}
                      </span>
                      <span
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${
                          syncStatus === 'error'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : isPersistentRedis
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                        }`}
                      >
                        {syncStatus === 'syncing' ? 'SYNC' : storageShortLabel}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-500 font-mono block truncate">
                      {user?.email}
                    </span>
                  </div>
                )}
              </button>
            </SidebarTooltip>

            <SidebarTooltip enabled={isCompact} label="Odhlásit se">
              <button
                type="button"
                onClick={() => logout()}
                aria-label="Odhlásit se"
                className={`p-2 rounded-xl text-slate-400 hover:text-rose-400 hover:bg-rose-950/30 transition-colors shrink-0 ${
                  isCompact ? 'w-10 h-9 flex items-center justify-center' : ''
                }`}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </SidebarTooltip>
          </div>
        </div>
      </aside>
    </Tooltip.Provider>
  );

  return (
    <>
      {/* Desktop Sticky Sidebar */}
      <div className="hidden lg:flex lg:sticky lg:top-0 lg:h-screen shrink-0 z-40">
        {renderSidebarBody(sidebarCollapsed, false)}
      </div>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={onMobileClose}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">
            {renderSidebarBody(false, true)}
          </div>
        </div>
      )}

      <AccountModal open={accountOpen} onOpenChange={setAccountOpen} />
      <LocalStorageExportModal open={localExportOpen} onOpenChange={setLocalExportOpen} />
    </>
  );
};
