import { describe, it, expect, beforeEach } from 'vitest';
import { handleApiRequest } from '../server/app';
import { MemoryStorage } from '../server/storage/memoryStorage';

describe('Server Storage & Portfolio Sync Integration Endpoints', () => {
  let storage: MemoryStorage;
  let authToken: string;
  let userId: string;

  beforeEach(async () => {
    storage = new MemoryStorage('pt:sync-test:');

    const regReq = new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        email: 'sync_test@domain.cz',
        password: 'StrongPassword123!',
        name: 'Sync Tester',
      }),
    });

    const regRes = await handleApiRequest(regReq, { storage });
    expect(regRes.status).toBe(201);
    const regJson = await regRes.json();
    authToken = regJson.accessToken;
    userId = regJson.user.id;
  });

  it('rejects unauthenticated /api/sync requests with 401 (no default_user fallback)', async () => {
    const getRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', { method: 'GET' }),
      { storage }
    );
    expect(getRes.status).toBe(401);

    const postRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ data: { holdings: [] } }),
      }),
      { storage }
    );
    expect(postRes.status).toBe(401);
  });

  it('synchronizes all 11 collections and preferences under authenticated user ID', async () => {
    const payload = {
      data: {
        profiles: [{ id: 'p1', name: 'Main', isDefault: true }],
        accounts: [{ id: 'acc1', name: 'XTB USD', brokerId: 'XTB', baseCurrency: 'USD' }],
        holdings: [{ id: 'h1', ticker: 'BRKB.US', shares: 15, currency: 'USD' }],
        lots: [{ id: 'l1', quantity: 15, openPrice: 350 }],
        clusters: [{ id: 'c1', name: 'US Equity' }],
        rules: [{ id: 'r1', pattern: 'BRKB' }],
        cashLedger: [{ id: 'cl1', amount: 1000 }],
        dividends: [{ id: 'div1', ticker: 'BRKB', grossAmount: 20 }],
        closedPositions: [{ id: 'cp1', ticker: 'AAPL', profitNative: 100 }],
        salaryConfigs: [{ profileId: 'p1', baseMonthlyNetSalaryCZK: 95000 }],
        expenseCategories: [{ id: 'exp1', name: 'Hypotéka', monthlyAmountCZK: 30000 }],
      },
      preferences: {
        displayCurrency: 'EUR',
        activeProfileId: 'p1',
      },
    };

    const postReq = new Request('http://localhost:3000/api/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify(payload),
    });

    const postRes = await handleApiRequest(postReq, { storage });
    expect(postRes.status).toBe(200);
    const postJson = await postRes.json();
    expect(postJson.success).toBe(true);
    expect(postJson.userId).toBe(userId);
    expect(postJson.counts.closedPositions).toBe(1);

    const getRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}` },
      }),
      { storage }
    );
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson.hasData).toBe(true);
    expect(getJson.data.holdings[0].ticker).toBe('BRKB.US');
    expect(getJson.data.closedPositions[0].ticker).toBe('AAPL');
    expect(getJson.preferences.displayCurrency).toBe('EUR');

    const delRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'fetch',
        },
      }),
      { storage }
    );
    expect(delRes.status).toBe(200);

    const verifyRes = await handleApiRequest(
      new Request('http://localhost:3000/api/sync', {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}` },
      }),
      { storage }
    );
    const verifyJson = await verifyRes.json();
    expect(verifyJson.hasData).toBe(false);
  });

  it('exposes scoped diagnostics for authenticated user and minimal /api/health', async () => {
    const inspectRes = await handleApiRequest(
      new Request('http://localhost:3000/api/storage/inspect', {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}` },
      }),
      { storage }
    );
    expect(inspectRes.status).toBe(200);
    const inspectJson = await inspectRes.json();
    expect(inspectJson.storage.type).toBe('memory');
    expect(inspectJson.storage.namespace).toBe('pt:sync-test:');

    const healthRes = await handleApiRequest(
      new Request('http://localhost:3000/api/health', { method: 'GET' }),
      { storage }
    );
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });
  });
});
