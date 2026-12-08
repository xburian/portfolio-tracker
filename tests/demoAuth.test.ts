import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleApiRequest } from '../server/app';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { StorageStatus } from '../server/storage/storageAdapter';

describe('Demo / Guest Local Auth Endpoints', () => {
  let storage: MemoryStorage;
  const origJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    storage = new MemoryStorage();
    process.env.JWT_SECRET = 'test-secret-for-demo-auth-endpoint-123456';
  });

  afterEach(() => {
    if (origJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = origJwtSecret;
    }
  });

  it('reports demoLoginAvailable=true in memory mode and logs in / re-logs in demo user', async () => {
    const capRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/capabilities'),
      { storage }
    );
    expect(capRes.status).toBe(200);
    const capJson = (await capRes.json()) as { demoLoginAvailable: boolean };
    expect(capJson.demoLoginAvailable).toBe(true);

    // First call registers Demo Host
    const res1 = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/demo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Origin: 'http://localhost:3000',
        },
      }),
      { storage }
    );
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as { user: { email: string; name: string }; accessToken: string };
    expect(json1.user.email).toBe('demo@local.dev');
    expect(json1.user.name).toBe('Demo Host');
    expect(json1.accessToken).toBeTruthy();

    // Second call logs into existing Demo Host
    const res2 = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/demo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Origin: 'http://localhost:3000',
        },
      }),
      { storage }
    );
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as { user: { email: string } };
    expect(json2.user.email).toBe('demo@local.dev');
  });

  it('disables and blocks demo login with 403 when persistent DB storage is connected', async () => {
    vi.spyOn(storage, 'getStatus').mockResolvedValue({
      type: 'upstash',
      connected: true,
      namespace: 'portfolio',
    } as StorageStatus);

    const capRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/capabilities'),
      { storage }
    );
    const capJson = (await capRes.json()) as { demoLoginAvailable: boolean };
    expect(capJson.demoLoginAvailable).toBe(false);

    const demoRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/demo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Origin: 'http://localhost:3000',
        },
      }),
      { storage }
    );
    expect(demoRes.status).toBe(403);
  });
});
