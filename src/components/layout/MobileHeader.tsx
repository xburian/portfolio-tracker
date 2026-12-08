import React from 'react';
import { Menu, PieChart, Upload, EyeOff } from 'lucide-react';
import { usePreferencesStore } from '@/lib/stores/usePreferencesStore';

interface MobileHeaderProps {
  onOpenMenu: () => void;
  onOpenImport: () => void;
}

const TAB_TITLES: Record<string, string> = {
  dashboard: 'Přehled',
  holdings: 'Pozice a akcie',
  budget: 'Rozpočet & Mzda',
  dividends: 'Dividendy',
  projection: 'Predikce bohatství',
  tax: 'Daně & Optimalizace',
  insights: 'Analytik & MCP',
  breakdown: 'Vizuální rozpad',
  clusters: 'Klastry & Pravidla',
};

export const MobileHeader: React.FC<MobileHeaderProps> = ({ onOpenMenu, onOpenImport }) => {
  const activeTab = usePreferencesStore((s) => s.activeTab);
  const privacyMode = usePreferencesStore((s) => s.privacyMode);
  const togglePrivacyMode = usePreferencesStore((s) => s.togglePrivacyMode);

  return (
    <header className="lg:hidden sticky top-0 z-40 h-14 px-4 border-b border-slate-800/80 bg-[#0B0E14]/90 backdrop-blur-xl flex items-center justify-between gap-2">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Otevřít navigaci"
          className="p-2 -ml-2 rounded-xl text-slate-300 hover:text-white hover:bg-slate-800/80 shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="w-7 h-7 rounded-lg bg-gradient-to-tr from-indigo-600 to-cyan-500 p-[1px] shrink-0">
          <div className="w-full h-full bg-[#0B0E14] rounded-[7px] flex items-center justify-center">
            <PieChart className="w-3.5 h-3.5 text-indigo-400" />
          </div>
        </div>
        <span className="text-sm font-bold text-white truncate">
          {TAB_TITLES[activeTab] || 'Portfolio Tracker'}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {privacyMode && (
          <button
            type="button"
            onClick={togglePrivacyMode}
            aria-label="Vypnout soukromý režim"
            className="p-2 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30"
          >
            <EyeOff className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenImport}
          aria-label="Nahrát výpis"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>Import</span>
        </button>
      </div>
    </header>
  );
};
