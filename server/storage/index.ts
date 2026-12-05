import { StorageAdapter, StorageUnavailableError } from './storageAdapter.js';
import { MemoryStorage } from './memoryStorage.js';
import { RedisStorage } from './redisStorage.js';
import { UpstashStorage } from './upstashStorage.js';

let storageInstance: StorageAdapter | null = null;
let initPromise: Promise<StorageAdapter> | null = null;

function isProductionRuntime(): boolean {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

export async function initStorage(): Promise<StorageAdapter> {
  if (storageInstance) {
    return storageInstance;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

    if (upstashUrl && upstashToken) {
      const upstash = new UpstashStorage(upstashUrl, upstashToken);
      const ok = await upstash.ping();
      if (!ok) {
        throw new StorageUnavailableError('Upstash Redis ping failed');
      }
      storageInstance = upstash;
      return storageInstance;
    }

    const requestedType = (process.env.STORAGE_TYPE || '').toLowerCase();
    const redisUrl = process.env.REDIS_URL;
    const isTcpRedisRequested =
      requestedType === 'redis' || (Boolean(redisUrl) && requestedType !== 'memory');

    if (isTcpRedisRequested) {
      const redis = new RedisStorage(redisUrl);
      const ok = await redis.init();
      if (ok) {
        storageInstance = redis;
        return storageInstance;
      }
      if (isProductionRuntime()) {
        await redis.disconnect();
        throw new StorageUnavailableError('Redis connection failed in production');
      }
      await redis.disconnect();
      console.warn('[Storage] Local Redis unreachable in non-production; using MemoryStorage.');
    }

    if (isProductionRuntime()) {
      throw new StorageUnavailableError('Persistent Redis storage is required in production');
    }

    storageInstance = new MemoryStorage();
    return storageInstance;
  })();

  try {
    return await initPromise;
  } catch (err) {
    // Clear cached promise so subsequent requests can recover from transient errors
    initPromise = null;
    storageInstance = null;
    throw err;
  }
}

export function setStorageForTests(adapter: StorageAdapter | null): void {
  storageInstance = adapter;
  initPromise = null;
}

export { MemoryStorage, RedisStorage, UpstashStorage, StorageUnavailableError };
export type { StorageAdapter };
