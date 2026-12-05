export type StorageBackendType = 'memory' | 'redis' | 'upstash';

export interface StorageStatus {
  type: StorageBackendType;
  connected: boolean;
  namespace: string;
}

export interface StorageEntry {
  key: string;
  value: string;
  ttlSeconds?: number;
}

export class StorageUnavailableError extends Error {
  constructor(message = 'Persistent Redis storage unavailable') {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}

export function resolveKeyPrefix(): string {
  if (process.env.REDIS_KEY_PREFIX !== undefined) {
    return process.env.REDIS_KEY_PREFIX;
  }
  return process.env.VERCEL_ENV === 'preview' ? 'pt:preview:' : 'pt:';
}

export interface StorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  setNX(key: string, value: string, ttlSeconds?: number): Promise<boolean>;
  mget(keys: string[]): Promise<(string | null)[]>;
  mset(entries: StorageEntry[]): Promise<void>;
  del(key: string): Promise<void>;
  delMany(keys: string[]): Promise<void>;
  has(key: string): Promise<boolean>;
  sadd(key: string, member: string, ttlSeconds?: number): Promise<void>;
  smembers(key: string): Promise<string[]>;
  srem(key: string, member: string): Promise<void>;
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>;
  ping(): Promise<boolean>;
  getStatus(): Promise<StorageStatus>;
  disconnect(): Promise<void>;
  getType(): StorageBackendType;
}
