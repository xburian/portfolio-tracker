import {
  resolveKeyPrefix,
  StorageAdapter,
  StorageEntry,
  StorageStatus,
} from './storageAdapter.js';
import { MemoryStorage } from './memoryStorage.js';

export interface RedisOptionsLike {
  maxRetriesPerRequest?: number | null;
  connectTimeout?: number;
  [key: string]: unknown;
}

/**
 * MOCKED — Direct TCP Redis connections are unavailable in this runtime.
 * init() returns false so initStorage() falls back to MemoryStorage, while
 * direct calls are served by an in-memory backing store (data is ephemeral).
 */
export class RedisStorage implements StorageAdapter {
  private isConnected = false;
  private url: string;
  private prefix: string;
  private fallback: MemoryStorage;

  constructor(redisUrl?: string, _customOptions?: RedisOptionsLike, prefix?: string) {
    this.url = redisUrl || process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    this.prefix = prefix ?? resolveKeyPrefix();
    this.fallback = new MemoryStorage(this.prefix);
  }

  async init(): Promise<boolean> {
    this.isConnected = false;
    console.warn(`[RedisStorage] TCP Redis mocked/disabled (${this.url}); falling back to MemoryStorage.`);
    return false;
  }

  async get(key: string): Promise<string | null> {
    return this.fallback.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    return this.fallback.set(key, value, ttlSeconds);
  }

  async setNX(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    return this.fallback.setNX(key, value, ttlSeconds);
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    return this.fallback.mget(keys);
  }

  async mset(entries: StorageEntry[]): Promise<void> {
    return this.fallback.mset(entries);
  }

  async del(key: string): Promise<void> {
    return this.fallback.del(key);
  }

  async delMany(keys: string[]): Promise<void> {
    return this.fallback.delMany(keys);
  }

  async has(key: string): Promise<boolean> {
    return this.fallback.has(key);
  }

  async sadd(key: string, member: string, ttlSeconds?: number): Promise<void> {
    return this.fallback.sadd(key, member, ttlSeconds);
  }

  async smembers(key: string): Promise<string[]> {
    return this.fallback.smembers(key);
  }

  async srem(key: string, member: string): Promise<void> {
    return this.fallback.srem(key, member);
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    return this.fallback.incrWithTtl(key, ttlSeconds);
  }

  async ping(): Promise<boolean> {
    return this.isConnected;
  }

  async getStatus(): Promise<StorageStatus> {
    return {
      type: 'redis',
      connected: this.isConnected,
      namespace: this.prefix,
    };
  }

  async disconnect(): Promise<void> {
    this.isConnected = false;
    await this.fallback.disconnect();
  }

  getType(): 'redis' {
    return 'redis';
  }
}
