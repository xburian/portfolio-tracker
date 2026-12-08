import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  HardDrive,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { usePortfolioStore } from '@/lib/stores/usePortfolioStore';
import { db } from '@/lib/db';
import { CashLedgerTransaction } from '@/types/portfolio';
import { LocalExportService, PortfolioExportDataset } from '@/lib/services/localExportService';
import { LocalDiskStatus, LocalDiskStorageService } from '@/lib/services/localDiskStorageService';

interface LocalStorageExportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const LocalStorageExportModal: React.FC<LocalStorageExportModalProps> = ({
  open,
  onOpenChange,
}) => {
  const accounts = usePortfolioStore((s) => s.accounts);
  const holdings = usePortfolioStore((s) => s.holdings);
  const lots = usePortfolioStore((s) => s.lots);
  const closedPositions = usePortfolioStore((s) => s.closedPositions);
  const dividends = usePortfolioStore((s) => s.dividends);
  const activeProfileId = usePortfolioStore((s) => s.activeProfileId);

  const [cashLedger, setCashLedger] = useState<CashLedgerTransaction[]>([]);

  const [diskStatus, setDiskStatus] = useState<LocalDiskStatus | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isFsSupported = LocalDiskStorageService.isSupported();

  const dataset: PortfolioExportDataset = {
    accounts,
    holdings,
    lots,
    closedPositions,
    dividends,
    cashLedger,
  };

  useEffect(() => {
    if (!open) return;
    setSuccessMsg(null);
    setErrorMsg(null);
    LocalDiskStorageService.getSavedDirectoryStatus()
      .then(setDiskStatus)
      .catch(() => setDiskStatus(null));
    db.cashLedger
      .toArray()
      .then((rows) => {
        const filtered = activeProfileId
          ? rows.filter((r) => !r.profileId || r.profileId === activeProfileId)
          : rows;
        setCashLedger(filtered);
      })
      .catch(() => setCashLedger([]));
  }, [open, activeProfileId]);

  const handlePickDirectory = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsBusy(true);
    try {
      const status = await LocalDiskStorageService.pickDirectory();
      setDiskStatus(status);
      if (status) {
        const res = await LocalDiskStorageService.writeDatasetToDirectory(dataset, {
          requestPermissionIfNeeded: true,
        });
        const refreshed = await LocalDiskStorageService.getSavedDirectoryStatus();
        setDiskStatus(refreshed);
        setSuccessMsg(
          `Složka "${res.directoryName}" připojena a uloženo ${res.filesWritten.length} souborů (CSV + snapshot).`
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Nepodařilo se vybrat složku.');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleWriteNow = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsBusy(true);
    try {
      const res = await LocalDiskStorageService.writeDatasetToDirectory(dataset, {
        requestPermissionIfNeeded: true,
      });
      const refreshed = await LocalDiskStorageService.getSavedDirectoryStatus();
      setDiskStatus(refreshed);
      setSuccessMsg(
        `Uloženo ${res.filesWritten.length} sjednocených CSV souborů do složky "${res.directoryName}".`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Zápis na disk se nezdařil.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleAutoSync = async (enabled: boolean) => {
    await LocalDiskStorageService.setAutoSync(enabled);
    setDiskStatus((prev) => (prev ? { ...prev, autoSync: enabled } : prev));
  };

  const handleClearDirectory = async () => {
    await LocalDiskStorageService.clearDirectory();
    setDiskStatus(null);
    setSuccessMsg('Lokální složka byla odpojena.');
  };

  const handleDownloadExcel = () => {
    setErrorMsg(null);
    const filename = LocalExportService.downloadExcelWorkbook(dataset);
    setSuccessMsg(`Stažen sjednocený Excel export: ${filename}`);
  };

  const handleDownloadCsv = (filename: string) => {
    setErrorMsg(null);
    const files = LocalExportService.buildAllCsvFiles(dataset);
    const content = files[filename];
    if (content) {
      LocalExportService.downloadCsvFile(filename, content);
      setSuccessMsg(`Stažen CSV soubor: ${filename}`);
    }
  };

  const handleDownloadAllCsv = () => {
    setErrorMsg(null);
    const files = LocalExportService.buildAllCsvFiles(dataset);
    for (const [name, content] of Object.entries(files)) {
      LocalExportService.downloadCsvFile(name, content);
    }
    setSuccessMsg(`Staženo všech ${Object.keys(files).length} sjednocených CSV souborů.`);
  };

  const csvDatasets = [
    { file: 'holdings.csv', label: 'Pozice (Holdings)', count: holdings.length },
    { file: 'lots.csv', label: 'Nákupní loty (Lots)', count: lots.length },
    { file: 'closed_positions.csv', label: 'Uzavřené obchody', count: closedPositions.length },
    { file: 'dividends.csv', label: 'Dividendy', count: dividends.length },
    { file: 'cash_ledger.csv', label: 'Hotovostní deník', count: cashLedger.length },
    { file: 'accounts.csv', label: 'Účty & Zůstatky', count: accounts.length },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 rounded-3xl bg-[#111622] border border-slate-800 shadow-2xl animate-in fade-in zoom-in-95">
          <div className="flex items-center justify-between pb-4 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <HardDrive className="w-4 h-4" />
              </div>
              <div>
                <Dialog.Title className="text-base font-bold text-white">
                  Lokální úložiště & Export dat (CSV / Excel)
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-slate-400">
                  Sjednocený formát napříč všemi brokery pro analýzu a lokální zálohu
                </Dialog.Description>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
              aria-label="Zavřít"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col gap-5 py-4">
            {successMsg && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>{successMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center gap-2 text-xs text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* 1. Local Directory Persistence */}
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-100 uppercase tracking-wider">
                    1. Trvalá složka na lokálním disku (CSV)
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Vyberte složku v počítači, kam se budou ukládat sjednocené CSV soubory.
                  </p>
                </div>
                {!isFsSupported && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                    Vyžaduje Chrome / Edge
                  </span>
                )}
              </div>

              {diskStatus ? (
                <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800/80 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-xs font-semibold text-slate-100 truncate font-mono">
                        {diskStatus.name}
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full border ${
                          diskStatus.hasPermission
                            ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                            : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        {diskStatus.hasPermission ? 'Připojeno' : 'Vyžaduje potvrzení'}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleClearDirectory}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-950/30 transition-colors"
                      title="Odpojit složku"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {diskStatus.lastSavedAt && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      Naposledy uloženo: {new Date(diskStatus.lastSavedAt).toLocaleString()}
                    </span>
                  )}

                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800/80 flex-wrap">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={diskStatus.autoSync}
                        onChange={(e) => handleToggleAutoSync(e.target.checked)}
                        className="rounded border-slate-700 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                      />
                      <span>Automaticky ukládat po importu</span>
                    </label>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handlePickDirectory}
                        disabled={isBusy}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-colors"
                      >
                        Změnit složku
                      </button>
                      <button
                        type="button"
                        onClick={handleWriteNow}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'Ukládám...' : 'Uložit na disk nyní'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handlePickDirectory}
                  disabled={!isFsSupported || isBusy}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold transition-colors"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>Vybrat lokální složku pro ukládání CSV</span>
                </button>
              )}
            </div>

            {/* 2. One-click Unified Excel & CSV Export */}
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-xs font-bold text-slate-100 uppercase tracking-wider">
                    2. Okamžitý export (Excel / CSV)
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Stáhněte si kompletní sjednocená data v jednom souboru `.xlsx` nebo jako `.csv`.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadExcel}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors shadow-md shadow-emerald-600/20"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Export do Excelu (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadAllCsv}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Všechny CSV</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {csvDatasets.map((item) => (
                  <button
                    key={item.file}
                    type="button"
                    onClick={() => handleDownloadCsv(item.file)}
                    className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-left transition-colors group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-slate-200 block truncate">
                          {item.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">{item.file}</span>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900 text-slate-300 border border-slate-800 group-hover:border-indigo-500/40 shrink-0">
                      {item.count}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
