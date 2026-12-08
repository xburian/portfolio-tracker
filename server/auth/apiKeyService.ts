import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { StorageAdapter } from '../storage/storageAdapter.js';
import { ApiKeyPublic, ApiKeyRecord, ApiKeyScope } from './types.js';

export const PAT_PREFIX = 'pt_pat_';
const MAX_KEYS_PER_USER = 20;

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'Název klíče je povinný').max(64),
  scopes: z
    .array(z.enum(['read', 'write', 'analyze']))
    .min(1, 'Vyberte alespoň jedno oprávnění')
    .max(3)
    .default(['read', 'write', 'analyze']),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});

export class ApiKeyService {
  private storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.storage = storage;
  }

  static hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  static toPublic(rec: ApiKeyRecord): ApiKeyPublic {
    return {
      keyId: rec.keyId,
      name: rec.name,
      prefix: rec.prefix,
      scopes: rec.scopes,
      createdAt: rec.createdAt,
      lastUsedAt: rec.lastUsedAt,
      expiresAt: rec.expiresAt,
    };
  }

  async createKey(
    userId: string,
    input: { name: string; scopes?: ApiKeyScope[]; expiresInDays?: number }
  ): Promise<{ key: ApiKeyPublic; token: string }> {
    const parsed = createApiKeySchema.safeParse(input);
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message || 'Neplatné parametry API klíče');
    }

    const existingIds = await this.storage.smembers(`user_pats:${userId}`);
    if (existingIds.length >= MAX_KEYS_PER_USER) {
      throw new Error(`Maximální počet API klíčů (${MAX_KEYS_PER_USER}) byl dosažen.`);
    }

    const keyId = randomBytes(4).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const token = `${PAT_PREFIX}${keyId}_${secret}`;
    const tokenHash = ApiKeyService.hashToken(token);
    const prefix = `${PAT_PREFIX}${keyId}_...${secret.slice(-4)}`;

    const now = new Date();
    const expiresAt = parsed.data.expiresInDays
      ? new Date(now.getTime() + parsed.data.expiresInDays * 86_400_000).toISOString()
      : undefined;

    const record: ApiKeyRecord = {
      keyId,
      userId,
      name: parsed.data.name,
      prefix,
      tokenHash,
      scopes: Array.from(new Set(parsed.data.scopes)),
      createdAt: now.toISOString(),
      expiresAt,
    };

    const ttlSeconds = parsed.data.expiresInDays
      ? parsed.data.expiresInDays * 86_400
      : undefined;

    await Promise.all([
      this.storage.set(`pat:hash:${tokenHash}`, JSON.stringify(record), ttlSeconds),
      this.storage.set(`pat:meta:${userId}:${keyId}`, JSON.stringify(record), ttlSeconds),
      this.storage.sadd(`user_pats:${userId}`, keyId),
    ]);

    return { key: ApiKeyService.toPublic(record), token };
  }

  async verifyToken(token: string): Promise<ApiKeyRecord | null> {
    if (!token || !token.startsWith(PAT_PREFIX)) return null;

    const tokenHash = ApiKeyService.hashToken(token);
    const raw = await this.storage.get(`pat:hash:${tokenHash}`);
    if (!raw) return null;

    let record: ApiKeyRecord;
    try {
      record = JSON.parse(raw) as ApiKeyRecord;
    } catch {
      return null;
    }

    if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
      await this.revokeKey(record.userId, record.keyId).catch(() => {});
      return null;
    }

    // Throttle lastUsedAt updates to at most once per 60s
    const nowMs = Date.now();
    const lastMs = record.lastUsedAt ? new Date(record.lastUsedAt).getTime() : 0;
    if (nowMs - lastMs > 60_000) {
      record.lastUsedAt = new Date(nowMs).toISOString();
      const remainingTtl = record.expiresAt
        ? Math.max(1, Math.floor((new Date(record.expiresAt).getTime() - nowMs) / 1000))
        : undefined;
      await Promise.all([
        this.storage.set(`pat:hash:${tokenHash}`, JSON.stringify(record), remainingTtl),
        this.storage.set(`pat:meta:${record.userId}:${record.keyId}`, JSON.stringify(record), remainingTtl),
      ]).catch(() => {});
    }

    return record;
  }

  async listKeys(userId: string): Promise<ApiKeyPublic[]> {
    const keyIds = await this.storage.smembers(`user_pats:${userId}`);
    if (keyIds.length === 0) return [];

    const metaKeys = keyIds.map((id) => `pat:meta:${userId}:${id}`);
    const values = await this.storage.mget(metaKeys);
    const results: ApiKeyPublic[] = [];

    for (let i = 0; i < keyIds.length; i++) {
      const raw = values[i];
      if (!raw) {
        await this.storage.srem(`user_pats:${userId}`, keyIds[i]).catch(() => {});
        continue;
      }
      try {
        const rec = JSON.parse(raw) as ApiKeyRecord;
        if (rec.expiresAt && new Date(rec.expiresAt).getTime() <= Date.now()) {
          await this.revokeKey(userId, rec.keyId).catch(() => {});
          continue;
        }
        results.push(ApiKeyService.toPublic(rec));
      } catch {
        // ignore corrupted record
      }
    }

    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async revokeKey(userId: string, keyId: string): Promise<boolean> {
    const metaKey = `pat:meta:${userId}:${keyId}`;
    const raw = await this.storage.get(metaKey);
    if (!raw) {
      await this.storage.srem(`user_pats:${userId}`, keyId);
      return false;
    }

    let tokenHash: string | null = null;
    try {
      const rec = JSON.parse(raw) as ApiKeyRecord;
      tokenHash = rec.tokenHash;
    } catch {
      // ignore
    }

    const keysToDelete = [metaKey];
    if (tokenHash) {
      keysToDelete.push(`pat:hash:${tokenHash}`);
    }

    await Promise.all([
      this.storage.delMany(keysToDelete),
      this.storage.srem(`user_pats:${userId}`, keyId),
    ]);

    return true;
  }
}
