import { randomBytes, randomUUID, scrypt as scryptCb, ScryptOptions, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { StorageAdapter } from '../storage/storageAdapter.js';
import {
  ACCESS_TOKEN_EXPIRY_SECONDS,
  JwtService,
  REFRESH_TOKEN_EXPIRY_SECONDS,
} from './jwtService.js';
import {
  AuthTokens,
  JwtAccessPayload,
  LoginDto,
  RefreshTokenRecord,
  RegisterDto,
  User,
  UserPublic,
} from './types.js';

function scryptPromise(
  password: string,
  salt: string,
  keylen: number,
  options: ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

// Precomputed valid scrypt hash for constant-time login checks when user doesn't exist
let cachedDummyHash: string | null = null;
async function getDummyHash(): Promise<string> {
  if (!cachedDummyHash) {
    cachedDummyHash = await AuthService.hashPassword('constant-time-dummy-password-check');
  }
  return cachedDummyHash;
}

export class AuthError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

const registerSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(254)
    .email('Neplatná emailová adresa')
    .refine((val) => !val.includes(':'), 'Neplatná emailová adresa'),
  password: z
    .string()
    .min(8, 'Heslo musí mít alespoň 8 znaků')
    .max(128, 'Heslo nesmí přesáhnout 128 znaků'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional(),
});

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(254)
    .email('Nesprávný email nebo heslo')
    .refine((val) => !val.includes(':'), 'Nesprávný email nebo heslo'),
  password: z.string().min(1).max(128),
});

export class AuthService {
  private storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.storage = storage;
  }

  static async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16).toString('hex');
    const derived = await scryptPromise(password, salt, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    return `scrypt:${SCRYPT_N}:${SCRYPT_R}:${SCRYPT_P}:${salt}:${derived.toString('hex')}`;
  }

  static async verifyPassword(password: string, storedHash: string): Promise<boolean> {
    if (!password || !storedHash || typeof storedHash !== 'string') return false;

    if (storedHash.startsWith('scrypt:')) {
      const parts = storedHash.split(':');
      if (parts.length !== 6) return false;
      const n = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const salt = parts[4];
      const expectedHex = parts[5];
      if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !/^[a-f0-9]+$/i.test(expectedHex)) {
        return false;
      }

      const expectedBuf = Buffer.from(expectedHex, 'hex');
      const derived = await scryptPromise(password, salt, expectedBuf.length, {
        N: n,
        r,
        p,
      });
      if (derived.length !== expectedBuf.length) return false;
      return timingSafeEqual(derived, expectedBuf);
    }

    // Legacy PBKDF2 hash support with constant-time verification
    if (storedHash.startsWith('pbkdf2:')) {
      const parts = storedHash.split(':');
      if (parts.length !== 3) return false;
      const saltHex = parts[1];
      const expectedHex = parts[2];
      if (!/^[a-f0-9]+$/i.test(saltHex) || saltHex.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(expectedHex)) {
        return false;
      }

      const salt = Buffer.from(saltHex, 'hex');
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
        keyMaterial,
        expectedBuf.length * 8
      );
      const actualBuf = Buffer.from(bits);
      if (actualBuf.length !== expectedBuf.length) return false;
      return timingSafeEqual(actualBuf, expectedBuf);
    }

    return false;
  }

  toPublicUser(user: User): UserPublic {
    const { passwordHash: _, ...publicUser } = user;
    return publicUser;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || normalizedEmail.includes(':')) return null;
    const userId = await this.storage.get(`user:email:${normalizedEmail}`);
    if (!userId) return null;
    return await this.getUserById(userId);
  }

  async getUserById(userId: string): Promise<User | null> {
    const raw = await this.storage.get(`user:${userId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  }

  async register(
    dto: RegisterDto,
    meta?: { userAgent?: string; ip?: string }
  ): Promise<{ user: UserPublic; tokens: AuthTokens }> {
    const parsed = registerSchema.safeParse(dto);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message || 'Neplatné registrační údaje', 400);
    }

    const normalizedEmail = parsed.data.email;
    const userId = randomUUID();
    const emailClaimKey = `user:email:${normalizedEmail}`;

    // Atomic claim prevents concurrent registration races on the same email
    const claimed = await this.storage.setNX(emailClaimKey, userId);
    if (!claimed) {
      throw new AuthError('Uživatel s tímto emailem již existuje', 409);
    }

    try {
      const passwordHash = await AuthService.hashPassword(parsed.data.password);
      const profileId = `profile_${randomUUID()}`;
      const nowIso = new Date().toISOString();

      const user: User = {
        id: userId,
        email: normalizedEmail,
        name: parsed.data.name || normalizedEmail.split('@')[0],
        passwordHash,
        // Always force standard user role on self-registration
        role: 'user',
        profileId,
        createdAt: nowIso,
        lastLoginAt: nowIso,
      };

      const accessToken = await JwtService.generateAccessToken(user);
      const { token: refreshToken, record: refreshRecord } = JwtService.generateRefreshTokenRecord(
        user.id,
        meta?.userAgent,
        meta?.ip
      );

      await this.storage.mset([
        { key: `user:${user.id}`, value: JSON.stringify(user) },
        {
          key: `refresh_token:${refreshRecord.tokenId}`,
          value: JSON.stringify(refreshRecord),
          ttlSeconds: REFRESH_TOKEN_EXPIRY_SECONDS,
        },
      ]);
      await this.storage.sadd(
        `refresh_family:${refreshRecord.familyId}`,
        refreshRecord.tokenId,
        REFRESH_TOKEN_EXPIRY_SECONDS
      );

      return {
        user: this.toPublicUser(user),
        tokens: {
          accessToken,
          refreshToken,
          tokenType: 'Bearer',
          expiresIn: ACCESS_TOKEN_EXPIRY_SECONDS,
        },
      };
    } catch (err) {
      // Roll back email claim if writing the user record failed
      await this.storage.del(emailClaimKey).catch(() => {});
      throw err;
    }
  }

  async login(
    dto: LoginDto,
    meta?: { userAgent?: string; ip?: string }
  ): Promise<{ user: UserPublic; tokens: AuthTokens }> {
    const parsed = loginSchema.safeParse(dto);
    if (!parsed.success) {
      throw new AuthError('Nesprávný email nebo heslo', 401);
    }

    const user = await this.findUserByEmail(parsed.data.email);
    if (!user) {
      // Constant-time mitigation against email enumeration
      await AuthService.verifyPassword(parsed.data.password, await getDummyHash());
      throw new AuthError('Nesprávný email nebo heslo', 401);
    }

    const isValid = await AuthService.verifyPassword(parsed.data.password, user.passwordHash);
    if (!isValid) {
      throw new AuthError('Nesprávný email nebo heslo', 401);
    }

    user.lastLoginAt = new Date().toISOString();
    const accessToken = await JwtService.generateAccessToken(user);
    const { token: refreshToken, record: refreshRecord } = JwtService.generateRefreshTokenRecord(
      user.id,
      meta?.userAgent,
      meta?.ip
    );

    await this.storage.mset([
      { key: `user:${user.id}`, value: JSON.stringify(user) },
      {
        key: `refresh_token:${refreshRecord.tokenId}`,
        value: JSON.stringify(refreshRecord),
        ttlSeconds: REFRESH_TOKEN_EXPIRY_SECONDS,
      },
    ]);
    await this.storage.sadd(
      `refresh_family:${refreshRecord.familyId}`,
      refreshRecord.tokenId,
      REFRESH_TOKEN_EXPIRY_SECONDS
    );

    return {
      user: this.toPublicUser(user),
      tokens: {
        accessToken,
        refreshToken,
        tokenType: 'Bearer',
        expiresIn: ACCESS_TOKEN_EXPIRY_SECONDS,
      },
    };
  }

  private async revokeFamily(familyId: string, userId: string): Promise<void> {
    const tokenIds = await this.storage.smembers(`refresh_family:${familyId}`);
    const keysToDelete = [
      ...tokenIds.map((id) => `refresh_token:${id}`),
      `refresh_family:${familyId}`,
    ];
    await this.storage.delMany(keysToDelete);
    // Immediately invalidate active access tokens issued up to now for this user
    const nowSec = Math.floor(Date.now() / 1000);
    await this.storage.set(`user_revoked_before:${userId}`, String(nowSec), ACCESS_TOKEN_EXPIRY_SECONDS);
  }

  async rotateRefreshToken(
    refreshTokenString: string,
    meta?: { userAgent?: string; ip?: string }
  ): Promise<{ user: UserPublic; tokens: AuthTokens }> {
    const parsedToken = JwtService.parseRefreshToken(refreshTokenString);
    if (!parsedToken) {
      throw new AuthError('Neplatný refresh token', 401);
    }

    const { tokenId, tokenSecret } = parsedToken;
    const lockKey = `refresh_lock:${tokenId}`;
    const acquired = await this.storage.setNX(lockKey, '1', 5);
    if (!acquired) {
      throw new AuthError('Souběžná obnova relace, zkuste to znovu', 401);
    }

    try {
      const rawRecord = await this.storage.get(`refresh_token:${tokenId}`);
      if (!rawRecord) {
        throw new AuthError('Refresh token nenalezen nebo vypršel', 401);
      }

      let record: RefreshTokenRecord;
      try {
        record = JSON.parse(rawRecord) as RefreshTokenRecord;
      } catch {
        await this.storage.del(`refresh_token:${tokenId}`);
        throw new AuthError('Neplatný refresh token', 401);
      }

      // Verify full refresh token secret before taking any family action
      if (!JwtService.verifyRefreshSecret(tokenSecret, record.tokenSecretHash)) {
        throw new AuthError('Neplatný refresh token', 401);
      }

      if (record.expiresAt <= Date.now()) {
        await this.storage.del(`refresh_token:${tokenId}`);
        await this.storage.srem(`refresh_family:${record.familyId}`, tokenId);
        throw new AuthError('Refresh token vypršel', 401);
      }

      if (record.isRevoked) {
        console.warn(`[Security Alert] Refresh token reuse detected for family ${record.familyId}`);
        await this.revokeFamily(record.familyId, record.userId);
        throw new AuthError('Detekováno zneužití tokenu. Relace byla z bezpečnostních důvodů ukončena.', 401);
      }

      const user = await this.getUserById(record.userId);
      if (!user) {
        await this.revokeFamily(record.familyId, record.userId);
        throw new AuthError('Uživatel již neexistuje', 401);
      }

      // Mark old token revoked for the remainder of its lifetime so reuse is caught
      const remainingSeconds = Math.max(60, Math.ceil((record.expiresAt - Date.now()) / 1000));
      record.isRevoked = true;

      const accessToken = await JwtService.generateAccessToken(user);
      const { token: newRefreshToken, record: newRefreshRecord } = JwtService.generateRefreshTokenRecord(
        user.id,
        meta?.userAgent || record.userAgent,
        meta?.ip || record.ip,
        record.familyId
      );

      await this.storage.mset([
        {
          key: `refresh_token:${tokenId}`,
          value: JSON.stringify(record),
          ttlSeconds: remainingSeconds,
        },
        {
          key: `refresh_token:${newRefreshRecord.tokenId}`,
          value: JSON.stringify(newRefreshRecord),
          ttlSeconds: REFRESH_TOKEN_EXPIRY_SECONDS,
        },
      ]);
      await this.storage.sadd(
        `refresh_family:${record.familyId}`,
        newRefreshRecord.tokenId,
        REFRESH_TOKEN_EXPIRY_SECONDS
      );

      return {
        user: this.toPublicUser(user),
        tokens: {
          accessToken,
          refreshToken: newRefreshToken,
          tokenType: 'Bearer',
          expiresIn: ACCESS_TOKEN_EXPIRY_SECONDS,
        },
      };
    } finally {
      await this.storage.del(lockKey).catch(() => {});
    }
  }

  async logout(refreshTokenString?: string | null, accessPayload?: JwtAccessPayload | null): Promise<void> {
    if (refreshTokenString) {
      const parsedToken = JwtService.parseRefreshToken(refreshTokenString);
      if (parsedToken) {
        const rawRecord = await this.storage.get(`refresh_token:${parsedToken.tokenId}`);
        if (rawRecord) {
          try {
            const record = JSON.parse(rawRecord) as RefreshTokenRecord;
            if (JwtService.verifyRefreshSecret(parsedToken.tokenSecret, record.tokenSecretHash)) {
              const tokenIds = await this.storage.smembers(`refresh_family:${record.familyId}`);
              await this.storage.delMany([
                ...tokenIds.map((id) => `refresh_token:${id}`),
                `refresh_token:${parsedToken.tokenId}`,
                `refresh_family:${record.familyId}`,
              ]);
            }
          } catch {
            // ignore corrupted record
          }
        }
      }
    }

    if (accessPayload?.jti) {
      const nowSec = Math.floor(Date.now() / 1000);
      const remaining = Math.max(1, (accessPayload.exp ?? nowSec + ACCESS_TOKEN_EXPIRY_SECONDS) - nowSec);
      await this.storage.set(`revoked_jti:${accessPayload.jti}`, '1', remaining);
    }
  }
}
