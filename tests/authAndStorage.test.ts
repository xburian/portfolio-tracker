import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { RedisStorage } from '../server/storage/redisStorage';
import { JwtService } from '../server/auth/jwtService';
import { AuthService } from '../server/auth/authService';
import { User } from '../server/auth/types';

describe('Storage Abstraction (In-Memory & Redis)', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage('pt:test:');
  });

  it('stores and retrieves key-value pairs', async () => {
    await storage.set('test:key', 'hello-world');
    expect(await storage.get('test:key')).toBe('hello-world');
    expect(await storage.has('test:key')).toBe(true);

    await storage.del('test:key');
    expect(await storage.get('test:key')).toBeNull();
    expect(await storage.has('test:key')).toBe(false);
  });

  it('handles TTL expiration properly', async () => {
    await storage.set('temp:key', 'expires-fast', 1);
    expect(await storage.get('temp:key')).toBe('expires-fast');

    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await storage.get('temp:key')).toBeNull();
  });

  it('supports atomic setNX, mget, mset, delMany, and sets', async () => {
    expect(await storage.setNX('lock:1', 'ownerA', 10)).toBe(true);
    expect(await storage.setNX('lock:1', 'ownerB', 10)).toBe(false);

    await storage.mset([
      { key: 'a', value: '1' },
      { key: 'b', value: '2' },
    ]);
    expect(await storage.mget(['a', 'b', 'c'])).toEqual(['1', '2', null]);

    await storage.sadd('fam:1', 't1', 60);
    await storage.sadd('fam:1', 't2', 60);
    expect(await storage.smembers('fam:1')).toEqual(['t1', 't2']);

    await storage.delMany(['a', 'b']);
    expect(await storage.mget(['a', 'b'])).toEqual([null, null]);
  });

  it('reports memory storage status with namespace', async () => {
    const status = await storage.getStatus();
    expect(status.type).toBe('memory');
    expect(status.connected).toBe(true);
    expect(status.namespace).toBe('pt:test:');
  });

  it('gracefully handles unreachable Redis connection without crashing', async () => {
    const redis = new RedisStorage('redis://127.0.0.1:54321', {
      connectTimeout: 500,
      maxRetriesPerRequest: 1,
    });
    const connected = await redis.init();
    expect(connected).toBe(false);

    const status = await redis.getStatus();
    expect(status.type).toBe('redis');
    expect(status.connected).toBe(false);

    await redis.disconnect();
  });
});

describe('JWT Access & Refresh Token Service', () => {
  const dummyUser: User = {
    id: 'user-uuid-1234',
    email: 'investor@example.com',
    name: 'Test Investor',
    passwordHash: 'dummy-hash',
    role: 'user',
    profileId: 'profile_test_default',
    createdAt: new Date().toISOString(),
  };

  it('generates and verifies a valid JWT Access Token with jti', async () => {
    const token = await JwtService.generateAccessToken(dummyUser);
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(3);

    const payload = await JwtService.verifyAccessToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.sub).toBe(dummyUser.id);
    expect(payload?.email).toBe(dummyUser.email);
    expect(payload?.role).toBe('user');
    expect(payload?.profileId).toBe('profile_test_default');
    expect(payload?.jti).toBeTruthy();
  });

  it('rejects tampered or malformed tokens', async () => {
    const token = await JwtService.generateAccessToken(dummyUser);
    const tampered = token.slice(0, -6) + 'abcdef';
    expect(await JwtService.verifyAccessToken(tampered)).toBeNull();
    expect(await JwtService.verifyAccessToken('invalid.token.here')).toBeNull();
  });

  it('generates random refresh tokens, parses tokenId/secret, and verifies secret hash', () => {
    const { token, record } = JwtService.generateRefreshTokenRecord(
      dummyUser.id,
      'Mozilla/5.0',
      '127.0.0.1'
    );
    expect(token.startsWith('rt_')).toBe(true);
    expect(record.userId).toBe(dummyUser.id);
    expect(record.familyId).toBeDefined();

    const parsed = JwtService.parseRefreshToken(token);
    expect(parsed?.tokenId).toBe(record.tokenId);
    expect(JwtService.verifyRefreshSecret(parsed!.tokenSecret, record.tokenSecretHash)).toBe(true);
    expect(JwtService.verifyRefreshSecret('wrong-secret', record.tokenSecretHash)).toBe(false);
  });
});

describe('Auth Service (scrypt Password Hashing, Registration, Login & Rotation)', () => {
  let storage: MemoryStorage;
  let authService: AuthService;

  beforeEach(() => {
    storage = new MemoryStorage('pt:auth:');
    authService = new AuthService(storage);
  });

  it('hashes and verifies passwords securely with scrypt', async () => {
    const pwd = 'MojeBezpecneHeslo2026!';
    const hash = await AuthService.hashPassword(pwd);
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(hash).not.toBe(pwd);

    expect(await AuthService.verifyPassword(pwd, hash)).toBe(true);
    expect(await AuthService.verifyPassword('SpatneHeslo', hash)).toBe(false);
  });

  it('registers a new user forcing role=user and rejects duplicates', async () => {
    const res = await authService.register({
      email: 'investor@seznam.cz',
      password: 'investorPassword123',
      name: 'Petr Novák',
    });

    expect(res.user.email).toBe('investor@seznam.cz');
    expect(res.user.name).toBe('Petr Novák');
    expect(res.user.role).toBe('user');
    expect(res.tokens.accessToken).toBeDefined();
    expect(res.tokens.refreshToken.startsWith('rt_')).toBe(true);
    expect(res.tokens.expiresIn).toBe(900);

    await expect(
      authService.register({
        email: 'investor@seznam.cz',
        password: 'differentPassword123',
      })
    ).rejects.toThrow('Uživatel s tímto emailem již existuje');
  });

  it('logs in existing user, rotates refresh token, and catches reuse', async () => {
    const reg = await authService.register({
      email: 'trader@example.com',
      password: 'password1234',
      name: 'Trader',
    });

    const login = await authService.login({
      email: 'trader@example.com',
      password: 'password1234',
    });
    expect(login.user.id).toBe(reg.user.id);

    const rotated = await authService.rotateRefreshToken(login.tokens.refreshToken);
    expect(rotated.tokens.refreshToken).not.toBe(login.tokens.refreshToken);

    await expect(authService.rotateRefreshToken(login.tokens.refreshToken)).rejects.toThrow(
      'Detekováno zneužití tokenu'
    );
  });

  it('logs out and revokes refresh token and access jti', async () => {
    const reg = await authService.register({
      email: 'logout@test.cz',
      password: 'password1234',
    });

    const payload = await JwtService.verifyAccessToken(reg.tokens.accessToken);
    await authService.logout(reg.tokens.refreshToken, payload);

    await expect(authService.rotateRefreshToken(reg.tokens.refreshToken)).rejects.toThrow(
      'Refresh token nenalezen nebo vypršel'
    );
    expect(await storage.get(`revoked_jti:${payload!.jti}`)).toBe('1');
  });
});
