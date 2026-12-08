import { AuthMiddleware } from '../auth/authMiddleware.js';
import { AuthContext } from '../auth/types.js';
import { StorageAdapter } from '../storage/storageAdapter.js';
import {
  BrokerImportService,
  ImportMode,
  upsertTransactionsSchema,
} from '../services/brokerImportService.js';
import { PortfolioAnalysisService } from '../services/portfolioAnalysisService.js';
import { PortfolioRepo } from '../services/portfolioRepo.js';
import {
  createRecommendationSchema,
  RecommendationService,
  updateRecommendationStatusSchema,
} from '../services/recommendationService.js';
import type { CurrencyCode } from '../../src/types/portfolio.js';
import type { RecommendationStatus } from '../../src/types/recommendation.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = '2025-03-26';

const MCP_TOOLS = [
  {
    name: 'get_portfolio_overview',
    description:
      'Load current portfolio profiles, accounts, holdings, lots, cash balances, and open recommendations.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'Optional profile ID to filter by (omit or "consolidated" for all).',
        },
      },
    },
  },
  {
    name: 'analyze_portfolio_health',
    description:
      'Run senior-analyst diagnostics on the current portfolio: live valuations, weights, HHI concentration, currency exposure, dividend totals, and Czech 3-year tax time-test status per holding.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string' },
        currency: { type: 'string', enum: ['CZK', 'EUR', 'USD', 'GBP'] },
      },
    },
  },
  {
    name: 'import_broker_statement',
    description:
      'Parse and import a broker statement (XTB .xlsx, Degiro .xlsx/.csv, IBKR .csv, Portu .pdf/.csv, or generic CSV) into the database, replacing or upserting records for that broker account.',
    inputSchema: {
      type: 'object',
      required: ['fileName'],
      properties: {
        fileName: { type: 'string', description: 'Original filename including extension (e.g. "xtb.xlsx", "ibkr.csv").' },
        base64: { type: 'string', description: 'Base64-encoded file bytes (recommended for .xlsx and .pdf).' },
        text: { type: 'string', description: 'Plain text content (for .csv files).' },
        profileId: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['replace_account', 'upsert_transactions'],
          default: 'replace_account',
        },
      },
    },
  },
  {
    name: 'upsert_transactions',
    description:
      'Add or replace structured lots, cash operations, or dividends for a broker account without needing a file.',
    inputSchema: {
      type: 'object',
      required: ['account'],
      properties: {
        profileId: { type: 'string' },
        mode: { type: 'string', enum: ['replace_account', 'upsert_transactions'], default: 'upsert_transactions' },
        account: {
          type: 'object',
          required: ['brokerId', 'accountNumber'],
          properties: {
            brokerId: { type: 'string', enum: ['XTB', 'DEGIRO', 'IBKR', 'PORTU', 'GENERIC_CSV', 'BANK', 'CASH'] },
            accountNumber: { type: 'string' },
            accountName: { type: 'string' },
            baseCurrency: { type: 'string', enum: ['CZK', 'EUR', 'USD', 'GBP'] },
          },
        },
        lots: { type: 'array', items: { type: 'object' } },
        cashOperations: { type: 'array', items: { type: 'object' } },
        dividends: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    name: 'list_recommendations',
    description: 'List saved AI / Senior Stock Analyst recommendations from the database.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string' },
        status: { type: 'string', enum: ['OPEN', 'ACKNOWLEDGED', 'APPLIED', 'DISMISSED'] },
        ticker: { type: 'string' },
      },
    },
  },
  {
    name: 'save_recommendation',
    description:
      'Save a structured investment recommendation or analyst brief to the Portfolio Tracker database so it appears in the Analyst Insights UI.',
    inputSchema: {
      type: 'object',
      required: ['action', 'title', 'rationale'],
      properties: {
        profileId: { type: 'string' },
        ticker: { type: 'string' },
        action: {
          type: 'string',
          enum: ['BUY_MORE', 'HOLD', 'TRIM', 'REBALANCE', 'TAX_HARVEST', 'RISK_ALERT', 'THESIS_NOTE'],
        },
        title: { type: 'string' },
        rationale: { type: 'string' },
        targetWeightPct: { type: 'number' },
        confidence: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] },
        horizon: { type: 'string', enum: ['SHORT', 'MEDIUM', 'LONG_TERM'] },
        source: { type: 'string' },
      },
    },
  },
  {
    name: 'update_recommendation_status',
    description: 'Update the status of a saved recommendation (OPEN, ACKNOWLEDGED, APPLIED, DISMISSED).',
    inputSchema: {
      type: 'object',
      required: ['id', 'status'],
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['OPEN', 'ACKNOWLEDGED', 'APPLIED', 'DISMISSED'] },
      },
    },
  },
];

const MCP_RESOURCES = [
  {
    uri: 'portfolio://summary',
    name: 'Portfolio Summary & Diagnostics',
    description: 'Live portfolio valuation, concentration, FX exposure, and tax time-test overview.',
    mimeType: 'application/json',
  },
  {
    uri: 'portfolio://recommendations/open',
    name: 'Open Analyst Recommendations',
    description: 'Currently open investment recommendations saved in the database.',
    mimeType: 'application/json',
  },
];

function jsonRpcOk(req: Request, id: string | number | null | undefined, result: unknown, jsonResponse: (req: Request, data: unknown, status?: number) => Response): Response {
  return jsonResponse(req, { jsonrpc: '2.0', id: id ?? null, result }, 200);
}

function jsonRpcErr(
  req: Request,
  id: string | number | null | undefined,
  code: number,
  message: string,
  jsonResponse: (req: Request, data: unknown, status?: number) => Response
): Response {
  return jsonResponse(req, { jsonrpc: '2.0', id: id ?? null, error: { code, message } }, 200);
}

export async function handleMcpRequest(
  req: Request,
  auth: AuthContext,
  storage: StorageAdapter,
  helpers: {
    jsonResponse: (req: Request, data: unknown, status?: number) => Response;
    readJsonWithLimit: (req: Request, maxBytes: number) => Promise<unknown>;
    enforceRateLimit: (
      storage: StorageAdapter,
      key: string,
      limit: number,
      windowSeconds: number
    ) => Promise<void>;
  }
): Promise<Response> {
  if (req.method !== 'POST') {
    return helpers.jsonResponse(req, { error: 'MCP endpoint expects POST JSON-RPC 2.0' }, 405);
  }

  const userId = auth.sub;
  const rateKey = auth.keyId ? `mcp:pat:${auth.keyId}` : `mcp:user:${userId}`;
  await helpers.enforceRateLimit(storage, rateKey, 120, 60);

  const rawBody = (await helpers.readJsonWithLimit(req, 10 * 1024 * 1024)) as JsonRpcRequest;
  if (!rawBody || rawBody.jsonrpc !== '2.0' || typeof rawBody.method !== 'string') {
    return jsonRpcErr(req, rawBody?.id, -32600, 'Invalid JSON-RPC 2.0 request', helpers.jsonResponse);
  }

  const { id, method, params = {} } = rawBody;

  if (method === 'initialize') {
    return jsonRpcOk(
      req,
      id,
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: {
          name: 'portfolio-tracker-mcp',
          version: '1.0.0',
        },
      },
      helpers.jsonResponse
    );
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return jsonRpcOk(req, id, {}, helpers.jsonResponse);
  }

  if (method === 'tools/list') {
    return jsonRpcOk(req, id, { tools: MCP_TOOLS }, helpers.jsonResponse);
  }

  if (method === 'resources/list') {
    return jsonRpcOk(req, id, { resources: MCP_RESOURCES }, helpers.jsonResponse);
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    if (!AuthMiddleware.hasScope(auth, 'read')) {
      return jsonRpcErr(req, id, -32003, 'Insufficient scope: read required', helpers.jsonResponse);
    }

    if (uri === 'portfolio://summary') {
      const analysis = await PortfolioAnalysisService.analyze(storage, userId);
      return jsonRpcOk(
        req,
        id,
        {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(analysis, null, 2),
            },
          ],
        },
        helpers.jsonResponse
      );
    }

    if (uri === 'portfolio://recommendations/open') {
      const recs = await RecommendationService.list(storage, userId, { status: 'OPEN' });
      return jsonRpcOk(
        req,
        id,
        {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(recs, null, 2),
            },
          ],
        },
        helpers.jsonResponse
      );
    }

    return jsonRpcErr(req, id, -32602, `Unknown resource URI: ${uri}`, helpers.jsonResponse);
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object'
      ? params.arguments
      : {}) as Record<string, unknown>;

    try {
      if (toolName === 'get_portfolio_overview') {
        if (!AuthMiddleware.hasScope(auth, 'read')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: read required', helpers.jsonResponse);
        }
        const profileId = typeof args.profileId === 'string' ? args.profileId : undefined;
        const loaded = await PortfolioRepo.load(storage, userId);
        const result =
          profileId && profileId !== 'consolidated'
            ? {
                revision: loaded.meta?.revision ?? 0,
                profileId,
                accounts: loaded.data.accounts.filter((a) => a.profileId === profileId),
                holdings: loaded.data.holdings.filter((h) => h.profileId === profileId),
                lots: loaded.data.lots.filter((l) => l.profileId === profileId),
                recommendations: loaded.data.recommendations.filter(
                  (r) => r.profileId === profileId
                ),
              }
            : {
                revision: loaded.meta?.revision ?? 0,
                profiles: loaded.data.profiles,
                accounts: loaded.data.accounts,
                holdings: loaded.data.holdings,
                lots: loaded.data.lots,
                recommendations: loaded.data.recommendations,
              };

        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'analyze_portfolio_health') {
        if (!AuthMiddleware.hasScope(auth, 'read') && !AuthMiddleware.hasScope(auth, 'analyze')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: read or analyze required', helpers.jsonResponse);
        }
        const analysis = await PortfolioAnalysisService.analyze(storage, userId, {
          profileId: typeof args.profileId === 'string' ? args.profileId : undefined,
          displayCurrency:
            typeof args.currency === 'string' ? (args.currency as CurrencyCode) : undefined,
        });
        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(analysis, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'import_broker_statement') {
        if (!AuthMiddleware.hasScope(auth, 'write')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: write required', helpers.jsonResponse);
        }
        const fileName = typeof args.fileName === 'string' ? args.fileName : '';
        if (!fileName) {
          return jsonRpcErr(req, id, -32602, 'Missing fileName', helpers.jsonResponse);
        }
        let fileData: Uint8Array | string;
        if (typeof args.base64 === 'string' && args.base64.length > 0) {
          fileData = new Uint8Array(Buffer.from(args.base64, 'base64'));
        } else if (typeof args.text === 'string' && args.text.length > 0) {
          fileData = args.text;
        } else {
          return jsonRpcErr(req, id, -32602, 'Provide either base64 or text', helpers.jsonResponse);
        }

        const summary = await BrokerImportService.importStatement(storage, userId, {
          fileName,
          data: fileData,
          profileId: typeof args.profileId === 'string' ? args.profileId : undefined,
          mode:
            args.mode === 'upsert_transactions' || args.mode === 'replace_account'
              ? (args.mode as ImportMode)
              : 'replace_account',
        });

        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'upsert_transactions') {
        if (!AuthMiddleware.hasScope(auth, 'write')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: write required', helpers.jsonResponse);
        }
        const parsed = upsertTransactionsSchema.parse(args);
        const summary = await BrokerImportService.upsertTransactions(storage, userId, parsed);
        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'list_recommendations') {
        if (!AuthMiddleware.hasScope(auth, 'read')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: read required', helpers.jsonResponse);
        }
        const recs = await RecommendationService.list(storage, userId, {
          profileId: typeof args.profileId === 'string' ? args.profileId : undefined,
          status: typeof args.status === 'string' ? (args.status as RecommendationStatus) : undefined,
          ticker: typeof args.ticker === 'string' ? args.ticker : undefined,
        });
        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(recs, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'save_recommendation') {
        if (!AuthMiddleware.hasScope(auth, 'write') && !AuthMiddleware.hasScope(auth, 'analyze')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: write or analyze required', helpers.jsonResponse);
        }
        const parsed = createRecommendationSchema.parse({
          ...args,
          source: typeof args.source === 'string' ? args.source : 'mcp',
        });
        const result = await RecommendationService.createBatch(storage, userId, [parsed]);
        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
          helpers.jsonResponse
        );
      }

      if (toolName === 'update_recommendation_status') {
        if (!AuthMiddleware.hasScope(auth, 'write')) {
          return jsonRpcErr(req, id, -32003, 'Insufficient scope: write required', helpers.jsonResponse);
        }
        const recId = typeof args.id === 'string' ? args.id : '';
        const parsed = updateRecommendationStatusSchema.parse({ status: args.status });
        const result = await RecommendationService.updateStatus(
          storage,
          userId,
          recId,
          parsed.status
        );
        return jsonRpcOk(
          req,
          id,
          { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
          helpers.jsonResponse
        );
      }

      return jsonRpcErr(req, id, -32601, `Unknown tool: ${toolName}`, helpers.jsonResponse);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tool execution error';
      return jsonRpcOk(
        req,
        id,
        {
          isError: true,
          content: [{ type: 'text', text: msg }],
        },
        helpers.jsonResponse
      );
    }
  }

  return jsonRpcErr(req, id, -32601, `Method not found: ${method}`, helpers.jsonResponse);
}
