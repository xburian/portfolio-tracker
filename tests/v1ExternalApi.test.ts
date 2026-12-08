import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { handleApiRequest } from '../server/app';
import { ApiKeyService } from '../server/auth/apiKeyService';

describe('External REST API v1 (/api/v1/*)', () => {
  let storage: MemoryStorage;
  let patToken: string;

  beforeEach(async () => {
    storage = new MemoryStorage();
    const regRes = await handleApiRequest(
      new Request('http://localhost:3001/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          email: 'investor@example.com',
          password: 'StrongPassword123!',
          name: 'Long Term Investor',
        }),
      }),
      { storage }
    );
    const regJson = await regRes.json();
    const svc = new ApiKeyService(storage);
    const created = await svc.createKey(regJson.user.id, {
      name: 'Automation Script',
      scopes: ['read', 'write', 'analyze'],
    });
    patToken = created.token;
  });

  it('imports a real XTB statement via /api/v1/import/statement and analyzes portfolio', async () => {
    const xtbPath = join(process.cwd(), 'sample_data', 'XTB_CZK_1726393.xlsx');
    const buf = readFileSync(xtbPath);

    const importRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/import/statement', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({
          fileName: 'XTB_CZK_1726393.xlsx',
          base64: buf.toString('base64'),
          mode: 'replace_account',
        }),
      }),
      { storage }
    );

    expect(importRes.status).toBe(200);
    const importJson = await importRes.json();
    expect(importJson.success).toBe(true);
    expect(importJson.brokerId).toBe('XTB');
    expect(importJson.holdingsCount).toBeGreaterThan(0);
    expect(importJson.revision).toBe(1);

    // Re-importing in replace_account mode should not duplicate lots
    const reimportRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/import/statement', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({
          fileName: 'XTB_CZK_1726393.xlsx',
          base64: buf.toString('base64'),
          mode: 'replace_account',
        }),
      }),
      { storage }
    );
    const reimportJson = await reimportRes.json();
    expect(reimportJson.holdingsCount).toBe(importJson.holdingsCount);
    expect(reimportJson.lotsCount).toBe(importJson.lotsCount);
    expect(reimportJson.revision).toBe(2);

    // Analyze portfolio
    const analysisRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/portfolio/analysis?currency=CZK', {
        method: 'GET',
        headers: { Authorization: `Bearer ${patToken}` },
      }),
      { storage }
    );
    expect(analysisRes.status).toBe(200);
    const analysis = await analysisRes.json();
    expect(analysis.summary.holdingsCount).toBe(importJson.holdingsCount);
    expect(analysis.summary.totalSecuritiesValue).toBeGreaterThan(0);
    expect(analysis.holdings[0].taxTimeTest).toBeDefined();
  });

  it('upserts structured transactions and saves/updates analyst recommendations', async () => {
    const txRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/transactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({
          mode: 'upsert_transactions',
          account: {
            brokerId: 'IBKR',
            accountNumber: 'U99999',
            baseCurrency: 'USD',
          },
          lots: [
            {
              ticketId: 'T-100',
              ticker: 'MSFT',
              name: 'Microsoft Corp',
              assetClass: 'EQUITY',
              type: 'BUY',
              quantity: 10,
              openPrice: 400,
              openDateUtc: '2024-01-15T10:00:00Z',
              instrumentCurrency: 'USD',
              reportedCurrentPrice: 430,
            },
          ],
        }),
      }),
      { storage }
    );
    expect(txRes.status).toBe(200);
    const txJson = await txRes.json();
    expect(txJson.holdingsCount).toBe(1);

    // Save recommendation
    const recRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/recommendations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({
          ticker: 'MSFT',
          action: 'HOLD',
          title: 'Core compounder — hold for 3Y time test',
          rationale: 'Strong cloud moat; lot is not yet 3Y tax-exempt.',
          confidence: 'HIGH',
          horizon: 'LONG_TERM',
          source: 'senior-analyst-test',
        }),
      }),
      { storage }
    );
    expect(recRes.status).toBe(201);
    const recJson = await recRes.json();
    expect(recJson.recommendations).toHaveLength(1);
    const recId = recJson.recommendations[0].id;

    // Update status
    const patchRes = await handleApiRequest(
      new Request(`http://localhost:3001/api/v1/recommendations/${recId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({ status: 'ACKNOWLEDGED' }),
      }),
      { storage }
    );
    expect(patchRes.status).toBe(200);
    const patchJson = await patchRes.json();
    expect(patchJson.recommendation.status).toBe('ACKNOWLEDGED');

    // Verify sync status revision advanced
    const syncStatusRes = await handleApiRequest(
      new Request('http://localhost:3001/api/sync/status', {
        method: 'GET',
        headers: { Authorization: `Bearer ${patToken}` },
      }),
      { storage }
    );
    const syncStatus = await syncStatusRes.json();
    expect(syncStatus.revision).toBeGreaterThanOrEqual(3);
  });
});
