import type { Redis as IoRedisClient, RedisOptions } from 'ioredis';
import {
  resolveKeyPrefix,
  StorageAdapter,
  StorageEntry,
  StorageStatus,
  StorageUnavailableError,
} from './storageAdapter.js';

export class RedisStorage implements StorageAdapter {
  private client: IoRedisClient | null = null;
  private isConnected = false;
  private url: string;
  private customOptions?: RedisOptions;
  private prefix: string;

  constructor(redisUrl?: string, customOptions?: RedisOptions, prefix?: string) {
    this.url = redisUrl || process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    this.customOptions = customOptions;
    this.prefix = prefix ?? resolveKeyPrefix();
  }

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  private async ensureClient(): Promise<IoRedisClient> {
    if (this.client) return this.client;

    const { default: Redis } = await import('ioredis');
    const options: RedisOptions = {
      maxRetriesPerRequest: 2,
      retryStrategy: (times) => Math.min(times * 200, 3000),
      lazyConnect: true,
      connectTimeout: 3000,
      ...this.customOptions,
    };

    const client = new Redis(this.url, options);
    client.on('connect', () => {
      this.isConnected = true;
    });
    client.on('ready', () => {
      this.isConnected = true;
    });
    client.on('error', () => {
      this.isConnected = false;
    });
    client.on('close', () => {
      this.isConnected = false;
    });

    this.client = client;
    return client;
  }

  private wrapError(action: string, err: unknown): never {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[RedisStorage] ${action} failed:`, msg);
    throw new StorageUnavailableError(`Redis ${action} failed`);
  }

  async init(): Promise<boolean> {
    try {
      const client = await this.ensureClient();
      if (client.status === 'wait') {
        await client.connect();
      }
      const res = await client.ping();
      this.isConnected = res === 'PONG';
      return this.isConnected;
    } catch (err: unknown) {
      this.isConnected = false;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[RedisStorage] Could not connect to Redis: ${msg}`);
      return false;
    }
  }

  async get(key: string): Promise<string | null> {
    try {
      const client = await this.ensureClient();
      return await client.get(this.k(key));
    } catch (err) {
      this.wrapError('get', err);
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    try {
      const client = await this.ensureClient();
      if (ttlSeconds && ttlSeconds > 0) {
        await client.set(this.k(key), value, 'EX', ttlSeconds);
      } else {
        await client.set(this.k(key), value);
      }
    } catch (err) {
      this.wrapError('set', err);
    }
  }

  async setNX(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    try {
      const client = await this.ensureClient();
      const res =
        ttlSeconds && ttlSeconds > 0
          ? await client.set(this.k(key), value, 'EX', ttlSeconds, 'NX')
          : await client.set(this.k(key), value, 'NX');
      return res === 'OK';
    } catch (err) {
      this.wrapError('setNX', err);
    }
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      const client = await this.ensureClient();
      return await client.mget(...keys.map((key) => this.k(key)));
    } catch (err) {
      this.wrapError('mget', err);
    }
  }

  async mset(entries: StorageEntry[]): Promise<void> {
    if (entries.length === 0) return;
    try {
      const client = await this.ensureClient();
      const multi = client.multi();
      for (const entry of entries) {
        if (entry.ttlSeconds && entry.ttlSeconds > 0) {
          multi.set(this.k(entry.key), entry.value, 'EX', entry.ttlSeconds);
        } else {
          multi.set(this.k(entry.key), entry.value);
        }
      }
      const results = await multi.exec();
      if (!results) {
        throw new Error('Redis transaction aborted');
      }
      for (const [execErr] of results) {
        if (execErr) throw execErr;
      }
    } catch (err) {
      this.wrapError('mset', err);
    }
  }

  async del(key: string): Promise<void> {
    try {
      const client = await this.ensureClient();
      await client.del(this.k(key));
    } catch (err) {
      this.wrapError('del', err);
    }
  }

  async delMany(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      const client = await this.ensureClient();
      await client.del(...keys.map((key) => this.k(key)));
    } catch (err) {
      this.wrapError('delMany', err);
    }
  }

  async has(key: string): Promise<boolean> {
    try {
      const client = await this.ensureClient();
      const count = await client.exists(this.k(key));
      return count > 0;
    } catch (err) {
      this.wrapError('has', err);
    }
  }

  async sadd(key: string, member: string, ttlSeconds?: number): Promise<void> {
    try {
      const client = await this.ensureClient();
      const fullKey = this.k(key);
      if (ttlSeconds && ttlSeconds > 0) {
        const multi = client.multi();
        multi.sadd(fullKey, member);
        multi.expire(fullKey, ttlSeconds);
        await multi.exec();
      } else {
        await client.sadd(fullKey, member);
      }
    } catch (err) {
      this.wrapError('sadd', err);
    }
  }

  async smembers(key: string): Promise<string[]> {
    try {
      const client = await this.ensureClient();
      return await client.smembers(this.k(key));
    } catch (err) {
      this.wrapError('smembers', err);
    }
  }

  async srem(key: string, member: string): Promise<void> {
    try {
      const client = await this.ensureClient();
      await client.srem(this.k(key), member);
    } catch (err) {
      this.wrapError('srem', err);
    }
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    try {
      const client = await this.ensureClient();
      const fullKey = this.k(key);
      const count = await client.incr(fullKey);
      if (count === 1 && ttlSeconds > 0) {
        await client.expire(fullKey, ttlSeconds);
      }
      return count;
    } catch (err) {
      this.wrapError('incrWithTtl', err);
    }
  }

  async ping(): Promise<boolean> {
    try {
      const client = await this.ensureClient();
      const res = await client.ping();
      this.isConnected = res === 'PONG';
      return this.isConnected;
    } catch {
      this.isConnected = false;
      return false;
    }
  }

  async getStatus(): Promise<StorageStatus> {
    return {
      type: 'redis',
      connected: this.isConnected,
      namespace: this.prefix,
    };
  }

  async disconnect(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  getType(): 'redis' {
    return 'redis';
  }
}
