import {
  resolveKeyPrefix,
  StorageAdapter,
  StorageEntry,
  StorageStatus,
} from './storageAdapter.js';

interface MemoryItem {
  value: string;
  expiresAt?: number;
}

interface MemorySet {
  members: Set<string>;
  expiresAt?: number;
}

export class MemoryStorage implements StorageAdapter {
  private store = new Map<string, MemoryItem>();
  private sets = new Map<string, MemorySet>();
  private prefix: string;

  constructor(prefix?: string) {
    this.prefix = prefix ?? resolveKeyPrefix();
  }

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  private isExpired(expiresAt?: number): boolean {
    return expiresAt !== undefined && expiresAt <= Date.now();
  }

  private purgeExpired(): void {
    for (const [key, item] of this.store.entries()) {
      if (this.isExpired(item.expiresAt)) {
        this.store.delete(key);
      }
    }
    for (const [key, setItem] of this.sets.entries()) {
      if (this.isExpired(setItem.expiresAt)) {
        this.sets.delete(key);
      }
    }
  }

  async get(key: string): Promise<string | null> {
    const fullKey = this.k(key);
    const item = this.store.get(fullKey);
    if (!item) return null;

    if (this.isExpired(item.expiresAt)) {
      this.store.delete(fullKey);
      return null;
    }

    return item.value;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined;
    this.store.set(this.k(key), { value, expiresAt });
  }

  async setNX(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    const fullKey = this.k(key);
    const existing = this.store.get(fullKey);
    if (existing) {
      if (this.isExpired(existing.expiresAt)) {
        this.store.delete(fullKey);
      } else {
        return false;
      }
    }
    const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined;
    this.store.set(fullKey, { value, expiresAt });
    return true;
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    return Promise.all(keys.map((key) => this.get(key)));
  }

  async mset(entries: StorageEntry[]): Promise<void> {
    for (const entry of entries) {
      await this.set(entry.key, entry.value, entry.ttlSeconds);
    }
  }

  async del(key: string): Promise<void> {
    const fullKey = this.k(key);
    this.store.delete(fullKey);
    this.sets.delete(fullKey);
  }

  async delMany(keys: string[]): Promise<void> {
    for (const key of keys) {
      await this.del(key);
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null;
  }

  async sadd(key: string, member: string, ttlSeconds?: number): Promise<void> {
    const fullKey = this.k(key);
    let entry = this.sets.get(fullKey);
    if (entry && this.isExpired(entry.expiresAt)) {
      this.sets.delete(fullKey);
      entry = undefined;
    }
    const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : entry?.expiresAt;
    if (!entry) {
      entry = { members: new Set(), expiresAt };
      this.sets.set(fullKey, entry);
    } else if (expiresAt !== undefined) {
      entry.expiresAt = expiresAt;
    }
    entry.members.add(member);
  }

  async smembers(key: string): Promise<string[]> {
    const fullKey = this.k(key);
    const entry = this.sets.get(fullKey);
    if (!entry) return [];
    if (this.isExpired(entry.expiresAt)) {
      this.sets.delete(fullKey);
      return [];
    }
    return Array.from(entry.members);
  }

  async srem(key: string, member: string): Promise<void> {
    const fullKey = this.k(key);
    const entry = this.sets.get(fullKey);
    if (!entry) return;
    if (this.isExpired(entry.expiresAt)) {
      this.sets.delete(fullKey);
      return;
    }
    entry.members.delete(member);
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const fullKey = this.k(key);
    const currentRaw = await this.get(key);
    if (currentRaw === null) {
      await this.set(key, '1', ttlSeconds);
      return 1;
    }
    const existing = this.store.get(fullKey);
    const next = (Number.parseInt(currentRaw, 10) || 0) + 1;
    this.store.set(fullKey, { value: String(next), expiresAt: existing?.expiresAt });
    return next;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async keys(pattern?: string): Promise<string[]> {
    this.purgeExpired();
    const unprefixed = Array.from(this.store.keys())
      .filter((k) => k.startsWith(this.prefix))
      .map((k) => k.slice(this.prefix.length));
    if (!pattern || pattern === '*') return unprefixed;
    if (pattern.length > 256) {
      return [];
    }

    const collapsed = pattern.replace(/\*+/g, '*');
    const escaped = collapsed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`);
    return unprefixed.filter((k) => regex.test(k));
  }

  async getStatus(): Promise<StorageStatus> {
    this.purgeExpired();
    return {
      type: 'memory',
      connected: true,
      namespace: this.prefix,
    };
  }

  async disconnect(): Promise<void> {
    this.store.clear();
    this.sets.clear();
  }

  getType(): 'memory' {
    return 'memory';
  }
}
