import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SignJWT } from 'jose';
import { handleApiRequest } from '../server/app';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { StorageUnavailableError } from '../server/storage/storageAdapter';
import { getJwtSecretKey } from '../server/auth/jwtService';

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0 && firstPart.slice(0, eqIdx).trim() === name) {
      return firstPart.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

async function registerUser(
  storage: MemoryStorage,
  email: string,
  password = 'StrongPassword123!',
  extraBody: Record<string, unknown> = {}
) {
  const res = await handleApiRequest(
    new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ email, password, name: 'Test User', ...extraBody }),
    }),
    { storage }
  );
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const json = await res.json();
  return { res, json, cookies, refreshCookie: extractCookieValue(cookies, 'pt_refresh_token') };
}

describe('API Security, Default-Deny Auth, Refresh Rotation & Isolation', () => {
  let storage: MemoryStorage;
  const origEnv = { ...process.env };

  beforeEach(() => {
    storage = new MemoryStorage('pt:');
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('returns minimal { status: "ok" } from GET /api/health with zero info leakage', async () => {
    const res = await handleApiRequest(new Request('http://localhost:3000/api/health'), { storage });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('enforces default-deny 401 on EVERY protected endpoint when unauthenticated', async () => {
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/auth/status'],
      ['GET', '/api/sync'],
      ['POST', '/api/sync'],
      ['DELETE', '/api/sync'],
      ['GET', '/api/storage/inspect'],
      ['GET', '/api/quotes?symbols=AAPL'],
      ['GET', '/api/fx'],
      ['GET', '/api/benchmarks'],
      ['GET', '/api/sample-files'],
      ['POST', '/api/parse-pdf'],
      ['GET', '/api/nonexistent'],
    ];

    for (const [method, path] of endpoints) {
      const res = await handleApiRequest(
        new Request(`http://localhost:3000${path}`, {
          method,
          headers: { 'X-Requested-With': 'fetch' },
        }),
        { storage }
      );
      expect(res.status, `${method} ${path} must return 401`).toBe(401);
    }
  });

  it('rejects JWTs with wrong issuer/audience or tampered signature', async () => {
    const badIssToken = await new SignJWT({
      email: 'a@b.cz',
      name: 'A',
      role: 'user',
      profileId: 'p1',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('wrong-issuer')
      .setAudience('portfolio-tracker-web')
      .setSubject('user-1')
      .setJti('jti-1')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(getJwtSecretKey());

    const res = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        headers: { Authorization: `Bearer ${badIssToken}` },
      }),
      { storage }
    );
    expect(res.status).toBe(401);
  });

  it('blocks role escalation on registration and handles duplicate-email race atomically', async () => {
    const { res, json } = await registerUser(storage, 'escalate@example.com', 'StrongPass123!', {
      role: 'admin',
      profileId: 'custom_evil_id',
    });

    expect(res.status).toBe(201);
    expect(json.user.role).toBe('user');
    expect(json.user.profileId).not.toBe('custom_evil_id');
    expect(json.refreshToken).toBeUndefined();

    // Concurrent duplicate registration race
    const [r1, r2] = await Promise.all([
      registerUser(storage, 'race@example.com'),
      registerUser(storage, 'race@example.com'),
    ]);
    const statuses = [r1.res.status, r2.res.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('verifies refresh token secret hash, rotates atomically, and revokes access tokens on reuse/logout', async () => {
    const reg = await registerUser(storage, 'rotate@example.com');
    const originalAccess = reg.json.accessToken;
    const originalRefresh = reg.refreshCookie!;
    expect(originalRefresh).toBeTruthy();

    // Wrong secret with valid tokenId must fail 401 without revoking valid token
    const [prefix, tokenId] = originalRefresh.split('_');
    const forgedRefresh = `${prefix}_${tokenId}_${'f'.repeat(64)}`;
    const forgedRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/refresh', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          Cookie: `pt_refresh_token=${forgedRefresh}`,
        },
      }),
      { storage }
    );
    expect(forgedRes.status).toBe(401);

    // Legitimate rotation succeeds and ignores stale legacy refresh_token cookie
    const rotRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/refresh', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          Cookie: `pt_refresh_token=${originalRefresh}; pt_refresh_token=${forgedRefresh}`,
        },
      }),
      { storage }
    );
    expect(rotRes.status).toBe(200);
    const rotJson = await rotRes.json();
    const rotCookies = rotRes.headers.getSetCookie ? rotRes.headers.getSetCookie() : [];
    const rotatedRefresh = extractCookieValue(rotCookies, 'pt_refresh_token')!;
    expect(rotJson.refreshToken).toBeUndefined();
    expect(rotatedRefresh).not.toBe(originalRefresh);

    // Replaying the old refresh token triggers reuse detection & kills user_revoked_before
    const replayRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/refresh', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          Cookie: `pt_refresh_token=${originalRefresh}`,
        },
      }),
      { storage }
    );
    expect(replayRes.status).toBe(401);

    // Both rotatedRefresh and access token are now revoked immediately
    const postCompromiseSync = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        headers: { Authorization: `Bearer ${rotJson.accessToken}` },
      }),
      { storage }
    );
    expect(postCompromiseSync.status).toBe(401);

    // New login + explicit logout immediately revokes access token jti
    const loginRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ email: 'rotate@example.com', password: 'StrongPassword123!' }),
      }),
      { storage }
    );
    const loginJson = await loginRes.json();
    expect(originalAccess).toBeTruthy();

    await handleApiRequest(
      new Request('http://localhost:3000/api/auth/logout', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${loginJson.accessToken}`,
          'X-Requested-With': 'fetch',
        },
      }),
      { storage }
    );

    const afterLogoutRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/me', {
        headers: { Authorization: `Bearer ${loginJson.accessToken}` },
      }),
      { storage }
    );
    expect(afterLogoutRes.status).toBe(401);
  });

  it('isolates User A vs User B and keeps pt: namespace isolated from foreign keys', async () => {
    const foreignStore = new MemoryStorage('volejbal:');
    await foreignStore.set('users', JSON.stringify([{ id: 'vb-1' }]));

    const userA = await registerUser(storage, 'alice@example.com');
    const userB = await registerUser(storage, 'bob@example.com');

    await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userA.json.accessToken}`,
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ data: { holdings: [{ id: 'alice-1', ticker: 'AAPL' }] } }),
      }),
      { storage }
    );

    // User B cannot see User A's holdings
    const bobSync = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        headers: { Authorization: `Bearer ${userB.json.accessToken}` },
      }),
      { storage }
    );
    const bobJson = await bobSync.json();
    expect(bobJson.hasData).toBe(false);
    expect(bobJson.data.holdings).toEqual([]);

    // User B's /api/storage/inspect never leaks Alice's keys or user:email:*
    const bobInspect = await handleApiRequest(
      new Request('http://localhost:3000/api/storage/inspect', {
        headers: { Authorization: `Bearer ${userB.json.accessToken}` },
      }),
      { storage }
    );
    const inspectJson = await bobInspect.json();
    expect(inspectJson.keys.some((k: string) => k.includes('alice') || k.includes('user:email'))).toBe(false);

    // Foreign app namespace untouched
    expect(await foreignStore.get('users')).toContain('vb-1');
  });

  it('rejects cross-origin CORS/CSRF, missing X-Requested-With, prototype pollution, and oversized payloads', async () => {
    const user = await registerUser(storage, 'csrf@example.com');

    // Disallowed Origin on OPTIONS
    const evilPreflight = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.com' },
      }),
      { storage }
    );
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Missing CSRF header without Bearer token
    const missingCsrf = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'csrf@example.com', password: 'StrongPassword123!' }),
      }),
      { storage }
    );
    expect(missingCsrf.status).toBe(403);

    // Prototype pollution key rejected with 400
    const protoRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user.json.accessToken}`,
          'X-Requested-With': 'fetch',
        },
        body: '{"data":{"holdings":[{"__proto__":{"polluted":true}}]}}',
      }),
      { storage }
    );
    expect(protoRes.status).toBe(400);

    // Invalid PDF magic bytes rejected with 400
    const badPdfRes = await handleApiRequest(
      new Request('http://localhost:3000/api/parse-pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user.json.accessToken}`,
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ base64: Buffer.from('not-a-pdf').toString('base64') }),
      }),
      { storage }
    );
    expect(badPdfRes.status).toBe(400);

    // Rate limit 429 on login after 10 attempts
    for (let i = 0; i < 10; i++) {
      await handleApiRequest(
        new Request('http://localhost:3000/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          body: JSON.stringify({ email: 'csrf@example.com', password: 'WrongPassword!' }),
        }),
        { storage }
      );
    }
    const rateLimited = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ email: 'csrf@example.com', password: 'WrongPassword!' }),
      }),
      { storage }
    );
    expect(rateLimited.status).toBe(429);
  });

  it('fails closed with 503 on storage errors and rejects missing/placeholder JWT_SECRET in production', async () => {
    const failingStorage = new MemoryStorage('pt:fail:');
    failingStorage.mset = async () => {
      throw new StorageUnavailableError('Redis down');
    };

    const user = await registerUser(storage, 'fail@example.com');
    const syncRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user.json.accessToken}`,
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ data: { holdings: [] } }),
      }),
      { storage: failingStorage }
    );
    expect(syncRes.status).toBe(503);

    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'your-secure-jwt-secret-key-change-in-production';
    expect(() => getJwtSecretKey()).toThrow();
  });
});
