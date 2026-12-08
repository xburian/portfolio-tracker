import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ActiveTab =
  | 'dashboard'
  | 'holdings'
  | 'budget'
  | 'dividends'
  | 'projection'
  | 'breakdown'
  | 'clusters'
  | 'tax'
  | 'insights';

interface PreferencesState {
  privacyMode: boolean;
  roundWholeNumbers: boolean;
  activeTab: ActiveTab;
  sidebarCollapsed: boolean;
  togglePrivacyMode: () => void;
  setPrivacyMode: (val: boolean) => void;
  toggleRoundWholeNumbers: () => void;
  setRoundWholeNumbers: (val: boolean) => void;
  setActiveTab: (tab: ActiveTab) => void;
  toggleSidebarCollapsed: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      privacyMode: false,
      roundWholeNumbers: true,
      activeTab: 'dashboard',
      sidebarCollapsed: false,
      togglePrivacyMode: () => set((s) => ({ privacyMode: !s.privacyMode })),
      setPrivacyMode: (privacyMode) => set({ privacyMode }),
      toggleRoundWholeNumbers: () => set((s) => ({ roundWholeNumbers: !s.roundWholeNumbers })),
      setRoundWholeNumbers: (roundWholeNumbers) => set({ roundWholeNumbers }),
      setActiveTab: (activeTab) => set({ activeTab }),
      toggleSidebarCollapsed: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
    }),
    { name: 'fintech-portfolio-preferences' }
  )
);
