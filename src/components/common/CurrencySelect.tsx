import React from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { CurrencyCode } from '@/types/portfolio';
import { useCurrencyStore } from '@/lib/stores/useCurrencyStore';

interface CurrencySelectProps {
  compact?: boolean;
}

export const CurrencySelect: React.FC<CurrencySelectProps> = ({ compact = false }) => {
  const displayCurrency = useCurrencyStore((s) => s.displayCurrency);
  const setDisplayCurrency = useCurrencyStore((s) => s.setDisplayCurrency);

  const currencies: CurrencyCode[] = ['CZK', 'EUR', 'USD'];

  if (compact) {
    return (
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={`Měna zobrazení: ${displayCurrency}`}
            className="w-10 h-10 rounded-xl bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-xs font-mono font-bold text-indigo-300 flex items-center justify-center transition-colors mx-auto"
          >
            {displayCurrency}
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="right"
            sideOffset={10}
            className="z-50 w-36 rounded-xl bg-slate-900 border border-slate-800 p-1.5 shadow-2xl backdrop-blur-xl"
          >
            <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-500">
              Měna zobrazení
            </div>
            {currencies.map((curr) => (
              <DropdownMenu.Item
                key={curr}
                onClick={() => setDisplayCurrency(curr)}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-mono cursor-pointer hover:bg-slate-800 text-slate-200 outline-none"
              >
                <span>{curr}</span>
                {displayCurrency === curr && <Check className="w-3.5 h-3.5 text-indigo-400" />}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    );
  }

  return (
    <div className="flex items-center p-1 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono font-medium shadow-inner w-full">
      {currencies.map((curr) => {
        const isActive = displayCurrency === curr;
        return (
          <button
            key={curr}
            type="button"
            onClick={() => setDisplayCurrency(curr)}
            className={`flex-1 px-2.5 py-1 rounded-lg transition-all duration-150 ${
              isActive
                ? 'bg-indigo-600 text-white font-semibold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {curr}
          </button>
        );
      })}
    </div>
  );
};
