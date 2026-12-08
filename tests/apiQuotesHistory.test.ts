import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleApiRequest } from '../server/app';
import { MemoryStorage } from '../server/storage/memoryStorage';

async function registerAndGetToken(storage: MemoryStorage): Promise<string> {
  const res = await handleApiRequest(
    new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({
        email: 'chartuser@example.com',
        password: 'StrongPassword123!',
        name: 'Chart User',
      }),
    }),
    { storage }
  );
  const json = (await res.json()) as { accessToken: string };
  return json.accessToken;
}

describe('GET /api/quotes/history', () => {
  let storage: MemoryStorage;
  const origFetch = globalThis.fetch;
  const origJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    storage = new MemoryStorage();
    process.env.JWT_SECRET = 'test-secret-for-quotes-history-endpoint-123456';
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = origJwtSecret;
    }
    vi.restoreAllMocks();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history?symbols=AAPL'),
      { storage }
    );
    expect(res.status).toBe(401);
  });

  it('validates symbols, range, and interval parameters', async () => {
    const token = await registerAndGetToken(storage);

    const missingRes = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { storage }
    );
    expect(missingRes.status).toBe(400);

    const badRangeRes = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history?symbols=AAPL&range=10y', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { storage }
    );
    expect(badRangeRes.status).toBe(400);

    const badIntervalRes = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history?symbols=AAPL&interval=1mo', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { storage }
    );
    expect(badIntervalRes.status).toBe(400);
  });

  it('fetches Yahoo Finance intraday series and caches subsequent requests', async () => {
    const token = await registerAndGetToken(storage);

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { currency: 'USD', previousClose: 195.5 },
                timestamp: [1796716800, 1796717700],
                indicators: { quote: [{ close: [196.0, 197.25] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const res1 = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history?symbols=AAPL&range=5d&interval=15m', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { storage }
    );
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      series: Record<string, { symbol: string; currency: string; previousClose: number; timestamps: number[]; closes: number[] }>;
    };
    expect(json1.series.AAPL.currency).toBe('USD');
    expect(json1.series.AAPL.previousClose).toBe(195.5);
    expect(json1.series.AAPL.timestamps).toEqual([1796716800, 1796717700]);
    expect(json1.series.AAPL.closes).toEqual([196.0, 197.25]);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second request should hit storage cache without calling fetch again
    const res2 = await handleApiRequest(
      new Request('http://localhost:3000/api/quotes/history?symbols=AAPL&range=5d&interval=15m', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { storage }
    );
    expect(res2.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
