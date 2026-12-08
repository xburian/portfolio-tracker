import { LocalExportService, PortfolioExportDataset } from '@/lib/services/localExportService';

interface DirectoryHandlePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}

export interface LocalDirectoryHandle {
  name: string;
  queryPermission?: (desc?: DirectoryHandlePermissionDescriptor) => Promise<PermissionState>;
  requestPermission?: (desc?: DirectoryHandlePermissionDescriptor) => Promise<PermissionState>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<{
    createWritable: () => Promise<{
      write: (data: string) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

export interface LocalDiskStatus {
  name: string;
  autoSync: boolean;
  hasPermission: boolean;
  lastSavedAt?: string;
}

const IDB_NAME = 'PortfolioTrackerLocalDisk';
const IDB_STORE = 'settings';
const HANDLE_KEY = 'directoryHandle';
const AUTOSYNC_KEY = 'autoSyncEnabled';
const LAST_SAVED_KEY = 'lastSavedAt';

function openDiskDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const memoryFallback = new Map<string, unknown>();

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDiskDb();
    const res = await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
    return res ?? ((memoryFallback.get(key) as T) ?? null);
  } catch {
    return (memoryFallback.get(key) as T) ?? null;
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  memoryFallback.set(key, value);
  try {
    const db = await openDiskDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Fallback to in-memory store if IndexedDB cannot clone mock handles in tests
  }
}

async function idbDel(key: string): Promise<void> {
  memoryFallback.delete(key);
  try {
    const db = await openDiskDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore
  }
}

export class LocalDiskStorageService {
  static isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
    );
  }

  static async getSavedDirectoryStatus(): Promise<LocalDiskStatus | null> {
    const handle = await idbGet<LocalDirectoryHandle>(HANDLE_KEY);
    if (!handle) return null;

    let hasPermission = true;
    if (typeof handle.queryPermission === 'function') {
      try {
        const perm = await handle.queryPermission({ mode: 'readwrite' });
        hasPermission = perm === 'granted';
      } catch {
        hasPermission = false;
      }
    }

    const autoSync = Boolean(await idbGet<boolean>(AUTOSYNC_KEY));
    const lastSavedAt = (await idbGet<string>(LAST_SAVED_KEY)) || undefined;

    return {
      name: handle.name,
      autoSync,
      hasPermission,
      lastSavedAt,
    };
  }

  static async pickDirectory(): Promise<LocalDiskStatus | null> {
    if (!this.isSupported()) {
      throw new Error('Tento prohlížeč nepodporuje přímý zápis do složky na disku (File System Access API). Použijte Chrome/Edge nebo exportujte CSV/Excel.');
    }

    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<LocalDirectoryHandle>;
      }
    ).showDirectoryPicker;

    const handle = await picker({ mode: 'readwrite' });
    if (typeof handle.requestPermission === 'function') {
      const perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        throw new Error('Nebylo uděleno oprávnění k zápisu do vybrané složky.');
      }
    }

    await idbSet(HANDLE_KEY, handle);
    const autoSync = await idbGet<boolean>(AUTOSYNC_KEY);
    if (autoSync === null) {
      await idbSet(AUTOSYNC_KEY, true);
    }

    return {
      name: handle.name,
      autoSync: autoSync ?? true,
      hasPermission: true,
    };
  }

  static async setAutoSync(enabled: boolean): Promise<void> {
    await idbSet(AUTOSYNC_KEY, enabled);
  }

  static async clearDirectory(): Promise<void> {
    await idbDel(HANDLE_KEY);
    await idbDel(AUTOSYNC_KEY);
    await idbDel(LAST_SAVED_KEY);
  }

  static async writeDatasetToDirectory(
    data: PortfolioExportDataset,
    options: { requestPermissionIfNeeded?: boolean } = {}
  ): Promise<{ directoryName: string; filesWritten: string[]; savedAt: string }> {
    const handle = await idbGet<LocalDirectoryHandle>(HANDLE_KEY);
    if (!handle) {
      throw new Error('Není vybrána žádná lokální složka.');
    }

    if (typeof handle.queryPermission === 'function') {
      let perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && options.requestPermissionIfNeeded && typeof handle.requestPermission === 'function') {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') {
        throw new Error('Chybí oprávnění k zápisu do vybrané složky.');
      }
    }

    const csvFiles = LocalExportService.buildAllCsvFiles(data);
    const savedAt = new Date().toISOString();
    const snapshot = JSON.stringify(
      {
        exportedAt: savedAt,
        counts: {
          accounts: data.accounts.length,
          holdings: data.holdings.length,
          lots: data.lots.length,
          closedPositions: data.closedPositions.length,
          dividends: data.dividends.length,
          cashLedger: data.cashLedger.length,
        },
      },
      null,
      2
    );

    const allFiles: Record<string, string> = {
      ...csvFiles,
      'portfolio_snapshot.json': snapshot,
    };

    const filesWritten: string[] = [];
    for (const [filename, content] of Object.entries(allFiles)) {
      const fileHandle = await handle.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();
      filesWritten.push(filename);
    }

    await idbSet(LAST_SAVED_KEY, savedAt);
    return {
      directoryName: handle.name,
      filesWritten,
      savedAt,
    };
  }

  static async autoSyncIfEnabled(data: PortfolioExportDataset): Promise<void> {
    try {
      const status = await this.getSavedDirectoryStatus();
      if (!status || !status.autoSync || !status.hasPermission) return;
      await this.writeDatasetToDirectory(data, { requestPermissionIfNeeded: false });
    } catch {
      // silent background sync
    }
  }
}
