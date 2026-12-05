import { Redis } from '@upstash/redis';
import {
  resolveKeyPrefix,
  StorageAdapter,
  StorageEntry,
  StorageStatus,
  StorageUnavailableError,
} from './storageAdapter.js';

export class UpstashStorage implements StorageAdapter {
  private redis: Redis;
  private prefix: string;

  constructor(url?: string, token?: string, prefix?: string) {
    const restUrl = url || process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
    const restToken = token || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

    if (!restUrl || !restToken) {
      throw new StorageUnavailableError('Upstash Redis credentials are not configured');
    }

    this.prefix = prefix ?? resolveKeyPrefix();
    // automaticDeserialization MUST be false so stored JSON strings stay raw strings
    this.redis = new Redis({
      url: restUrl,
      token: restToken,
      automaticDeserialization: false,
    });
  }

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  private wrapError(action: string, err: unknown): never {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[UpstashStorage] ${action} failed:`, msg);
    throw new StorageUnavailableError(`Upstash Redis ${action} failed`);
  }

  async get(key: string): Promise<string | null> {
    try {
      const value = await this.redis.get<string | null>(this.k(key));
      if (value === null || value === undefined) return null;
      return typeof value === 'string' ? value : JSON.stringify(value);
    } catch (err) {
      this.wrapError('get', err);
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await this.redis.set(this.k(key), value, { ex: ttlSeconds });
      } else {
        await this.redis.set(this.k(key), value);
      }
    } catch (err) {
      this.wrapError('set', err);
    }
  }

  async setNX(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    try {
      const res =
        ttlSeconds && ttlSeconds > 0
          ? await this.redis.set(this.k(key), value, { nx: true, ex: ttlSeconds })
          : await this.redis.set(this.k(key), value, { nx: true });
      return res === 'OK';
    } catch (err) {
      this.wrapError('setNX', err);
    }
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      const prefixed = keys.map((key) => this.k(key));
      const values = await this.redis.mget<(string | null)[]>(...prefixed);
      return values.map((val) => {
        if (val === null || val === undefined) return null;
        return typeof val === 'string' ? val : JSON.stringify(val);
      });
    } catch (err) {
      this.wrapError('mget', err);
    }
  }

  async mset(entries: StorageEntry[]): Promise<void> {
    if (entries.length === 0) return;
    try {
      const pipeline = this.redis.pipeline();
      for (const entry of entries) {
        if (entry.ttlSeconds && entry.ttlSeconds > 0) {
          pipeline.set(this.k(entry.key), entry.value, { ex: entry.ttlSeconds });
        } else {
          pipeline.set(this.k(entry.key), entry.value);
        }
      }
      await pipeline.exec();
    } catch (err) {
      this.wrapError('mset', err);
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.redis.del(this.k(key));
    } catch (err) {
      this.wrapError('del', err);
    }
  }

  async delMany(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.del(...keys.map((key) => this.k(key)));
    } catch (err) {
      this.wrapError('delMany', err);
    }
  }

  async has(key: string): Promise<boolean> {
    try {
      const count = await this.redis.exists(this.k(key));
      return count > 0;
    } catch (err) {
      this.wrapError('has', err);
    }
  }

  async sadd(key: string, member: string, ttlSeconds?: number): Promise<void> {
    try {
      const fullKey = this.k(key);
      if (ttlSeconds && ttlSeconds > 0) {
        const pipeline = this.redis.pipeline();
        pipeline.sadd(fullKey, member);
        pipeline.expire(fullKey, ttlSeconds);
        await pipeline.exec();
      } else {
        await this.redis.sadd(fullKey, member);
      }
    } catch (err) {
      this.wrapError('sadd', err);
    }
  }

  async smembers(key: string): Promise<string[]> {
    try {
      const members = await this.redis.smembers(this.k(key));
      return members.map((m) => String(m));
    } catch (err) {
      this.wrapError('smembers', err);
    }
  }

  async srem(key: string, member: string): Promise<void> {
    try {
      await this.redis.srem(this.k(key), member);
    } catch (err) {
      this.wrapError('srem', err);
    }
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    try {
      const fullKey = this.k(key);
      const count = await this.redis.incr(fullKey);
      if (count === 1 && ttlSeconds > 0) {
        await this.redis.expire(fullKey, ttlSeconds);
      }
      return count;
    } catch (err) {
      this.wrapError('incrWithTtl', err);
    }
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.redis.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async getStatus(): Promise<StorageStatus> {
    const connected = await this.ping();
    return {
      type: 'upstash',
      connected,
      namespace: this.prefix,
    };
  }

  async disconnect(): Promise<void> {
    // HTTP REST client has no persistent socket to close
  }

  getType(): 'upstash' {
    return 'upstash';
  }
}
