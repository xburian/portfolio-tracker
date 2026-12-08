import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { handleApiRequest } from '../server/app';
import { ApiKeyService } from '../server/auth/apiKeyService';

describe('Streamable HTTP MCP Endpoint (/api/mcp)', () => {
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
          email: 'mcp-user@example.com',
          password: 'StrongPassword123!',
        }),
      }),
      { storage }
    );
    const regJson = await regRes.json();
    const svc = new ApiKeyService(storage);
    const created = await svc.createKey(regJson.user.id, {
      name: 'MCP Client',
      scopes: ['read', 'write', 'analyze'],
    });
    patToken = created.token;
  });

  async function callMcp(method: string, params?: Record<string, unknown>) {
    const res = await handleApiRequest(
      new Request('http://localhost:3001/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        }),
      }),
      { storage }
    );
    expect(res.status).toBe(200);
    return await res.json();
  }

  it('handles initialize and tools/list', async () => {
    const init = await callMcp('initialize');
    expect(init.result.serverInfo.name).toBe('portfolio-tracker-mcp');

    const toolsList = await callMcp('tools/list');
    const names = toolsList.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('get_portfolio_overview');
    expect(names).toContain('analyze_portfolio_health');
    expect(names).toContain('import_broker_statement');
    expect(names).toContain('save_recommendation');
  });

  it('executes upsert_transactions, analyze_portfolio_health, and save_recommendation via tools/call', async () => {
    const upsert = await callMcp('tools/call', {
      name: 'upsert_transactions',
      arguments: {
        account: {
          brokerId: 'IBKR',
          accountNumber: 'U12345',
          baseCurrency: 'EUR',
        },
        lots: [
          {
            ticketId: 'LOT-1',
            ticker: 'VWCE.DE',
            name: 'Vanguard FTSE All-World',
            assetClass: 'ETF',
            type: 'BUY',
            quantity: 20,
            openPrice: 110,
            openDateUtc: '2023-01-10T09:00:00Z',
            instrumentCurrency: 'EUR',
            reportedCurrentPrice: 128,
          },
        ],
      },
    });
    const upsertText = JSON.parse(upsert.result.content[0].text);
    expect(upsertText.holdingsCount).toBe(1);

    const analysis = await callMcp('tools/call', {
      name: 'analyze_portfolio_health',
      arguments: { currency: 'EUR' },
    });
    const analysisData = JSON.parse(analysis.result.content[0].text);
    expect(analysisData.summary.totalSecuritiesValue).toBeCloseTo(2560, 1);

    const saveRec = await callMcp('tools/call', {
      name: 'save_recommendation',
      arguments: {
        ticker: 'VWCE.DE',
        action: 'BUY_MORE',
        title: 'Continue monthly DCA into VWCE',
        rationale: 'Core global equity anchor with low TER.',
        targetWeightPct: 70,
        confidence: 'HIGH',
        horizon: 'LONG_TERM',
      },
    });
    const savedData = JSON.parse(saveRec.result.content[0].text);
    expect(savedData.created).toHaveLength(1);
    expect(savedData.created[0].source).toBe('mcp');
  });
});
