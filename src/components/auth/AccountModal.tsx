import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  X,
  LogOut,
  Database,
  KeyRound,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  UploadCloud,
  ShieldCheck,
} from 'lucide-react';
import { useAuthStore } from '@/lib/stores/useAuthStore';
import { ServerSyncService } from '@/lib/services/serverSyncService';

interface AccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({ open, onOpenChange }) => {
  const user = useAuthStore((s) => s.user);
  const storageStatus = useAuthStore((s) => s.storageStatus);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const lastSyncError = useAuthStore((s) => s.lastSyncError);
  const logout = useAuthStore((s) => s.logout);
  const fetchStorageStatus = useAuthStore((s) => s.fetchStorageStatus);

  const [manualMessage, setManualMessage] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);

  if (!user) return null;

  const isPersistentRedis = storageStatus?.type === 'upstash' || storageStatus?.type === 'redis';
  const storageLabel =
    storageStatus?.type === 'upstash'
      ? 'Upstash Redis (Cloud)'
      : storageStatus?.type === 'redis'
        ? 'Produkční Redis'
        : 'Lokální In-Memory (dev)';

  const handleManualSync = async () => {
    setManualMessage(null);
    setManualError(null);
    const res = await ServerSyncService.pushToBackend(true);
    if (res) {
      await fetchStorageStatus();
      setManualMessage(
        `Synchronizováno do ${isPersistentRedis ? 'Redis databáze' : 'úložiště'} (${new Date(res.syncedAt || Date.now()).toLocaleTimeString()})`
      );
    } else {
      setManualError(useAuthStore.getState().lastSyncError || 'Synchronizace se nezdařila.');
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md max-h-[90vh] overflow-y-auto p-6 rounded-3xl bg-[#111622] border border-slate-800 shadow-2xl animate-in fade-in zoom-in-95">
          <div className="flex items-center justify-between pb-4 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <Dialog.Title className="text-base font-bold text-white">
                  Účet & Redis synchronizace
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-slate-400">
                  Správa relace a perzistence v databázi
                </Dialog.Description>
              </div>
            </div>
            <button
              onClick={() => onOpenChange(false)}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
              aria-label="Zavřít"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col gap-4 py-4">
            {/* User Info */}
            <div className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-indigo-600 to-cyan-500 flex items-center justify-center font-bold text-white shadow-md shrink-0">
                  {user.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <span className="font-semibold text-slate-100 block text-sm truncate">{user.name}</span>
                  <span className="text-xs text-slate-400 block font-mono truncate">{user.email}</span>
                </div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase font-semibold shrink-0">
                {user.role}
              </span>
            </div>

            {/* Feedback alerts */}
            {manualMessage && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>{manualMessage}</span>
              </div>
            )}
            {(manualError || (syncStatus === 'error' && lastSyncError)) && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center gap-2 text-xs text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{manualError || lastSyncError}</span>
              </div>
            )}

            {/* Security & Storage details */}
            <div className="p-3.5 rounded-2xl bg-slate-900/50 border border-slate-800/80 flex flex-col gap-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>JWT Access Token:</span>
                </span>
                <span className="font-mono text-emerald-400 font-medium">15 min (HS256)</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>Refresh Token:</span>
                </span>
                <span className="font-mono text-emerald-400 font-medium">7 dní (HttpOnly rotace)</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/70 min-w-0">
                <span className="text-slate-400 flex items-center gap-1.5 shrink-0">
                  <Database className={`w-3.5 h-3.5 ${isPersistentRedis ? 'text-emerald-400' : 'text-amber-400'}`} />
                  <span>Databázové úložiště:</span>
                </span>
                <span className={`font-mono font-semibold truncate min-w-0 ${isPersistentRedis ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {storageLabel}
                </span>
              </div>
              {storageStatus?.namespace && (
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <span className="text-slate-400 shrink-0">Prefix klíčů:</span>
                  <span className="font-mono text-slate-300 truncate min-w-0">{storageStatus.namespace}</span>
                </div>
              )}
              {storageStatus?.entityBreakdown && (
                <div className="grid grid-cols-2 gap-1.5 pt-2 text-[10px] text-slate-400 font-mono">
                  <div className="bg-slate-950/60 px-2 py-1 rounded border border-slate-800/50">
                    Akcie & Pozice: <span className="text-emerald-400">{storageStatus.entityBreakdown.holdings || 0}</span>
                  </div>
                  <div className="bg-slate-950/60 px-2 py-1 rounded border border-slate-800/50">
                    Účty: <span className="text-emerald-400">{storageStatus.entityBreakdown.accounts || 0}</span>
                  </div>
                  <div className="bg-slate-950/60 px-2 py-1 rounded border border-slate-800/50">
                    Dividendy: <span className="text-emerald-400">{storageStatus.entityBreakdown.dividends || 0}</span>
                  </div>
                  <div className="bg-slate-950/60 px-2 py-1 rounded border border-slate-800/50">
                    Rozpočet: <span className="text-emerald-400">{(storageStatus.entityBreakdown.salaryConfigs || 0) + (storageStatus.entityBreakdown.expenseCategories || 0)}</span>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={syncStatus === 'syncing'}
              onClick={handleManualSync}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 text-xs font-semibold transition-all disabled:opacity-50"
            >
              <UploadCloud className={`w-4 h-4 ${syncStatus === 'syncing' ? 'animate-bounce' : ''}`} />
              <span>
                {syncStatus === 'syncing'
                  ? 'Ukládám do databáze...'
                  : `Synchronizovat do ${isPersistentRedis ? 'Redis DB' : 'úložiště'}`}
              </span>
            </button>

            <button
              type="button"
              onClick={async () => {
                onOpenChange(false);
                await logout();
              }}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-rose-300 border border-slate-700/60 text-xs font-semibold transition-colors"
            >
              <LogOut className="w-4 h-4 text-rose-400" />
              <span>Odhlásit se a vymazat lokální relaci</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
