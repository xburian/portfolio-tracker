import { z } from 'zod';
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

const MAX_STATEMENT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

const statementJsonSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  base64: z.string().min(1).optional(),
  text: z.string().min(1).optional(),
  profileId: z.string().min(1).max(128).optional(),
  mode: z.enum(['replace_account', 'upsert_transactions']).default('replace_account'),
});

const batchRecommendationsSchema = z.union([
  createRecommendationSchema,
  z.object({
    recommendations: z.array(createRecommendationSchema).min(1).max(50),
  }),
]);

export interface RouterHelpers {
  jsonResponse: (req: Request, data: unknown, status?: number) => Response;
  readJsonWithLimit: (req: Request, maxBytes: number) => Promise<unknown>;
  enforceRateLimit: (
    storage: StorageAdapter,
    key: string,
    limit: number,
    windowSeconds: number
  ) => Promise<void>;
}

export async function handleV1Request(
  req: Request,
  pathname: string,
  url: URL,
  auth: AuthContext,
  storage: StorageAdapter,
  helpers: RouterHelpers
): Promise<Response | null> {
  if (!pathname.startsWith('/api/v1/')) return null;

  const userId = auth.sub;
  const rateKey = auth.keyId ? `v1:pat:${auth.keyId}` : `v1:user:${userId}`;
  await helpers.enforceRateLimit(storage, rateKey, 120, 60);

  // GET /api/v1/portfolio
  if (pathname === '/api/v1/portfolio' && req.method === 'GET') {
    if (!AuthMiddleware.hasScope(auth, 'read')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: read required' }, 403);
    }

    const profileId = url.searchParams.get('profileId') || undefined;
    const { hasData, data, preferences, meta } = await PortfolioRepo.load(storage, userId);

    if (!profileId || profileId === 'consolidated') {
      return helpers.jsonResponse(req, {
        hasData,
        revision: meta?.revision ?? 0,
        syncedAt: meta?.syncedAt || null,
        preferences,
        data,
      });
    }

    const filterProfile = <T extends { profileId?: string }>(items: T[]) =>
      items.filter((item) => item.profileId === profileId);

    return helpers.jsonResponse(req, {
      hasData,
      profileId,
      revision: meta?.revision ?? 0,
      syncedAt: meta?.syncedAt || null,
      preferences,
      data: {
        profiles: data.profiles.filter((p) => p.id === profileId),
        accounts: filterProfile(data.accounts),
        holdings: filterProfile(data.holdings),
        lots: filterProfile(data.lots),
        clusters: filterProfile(data.clusters),
        rules: filterProfile(data.rules),
        cashLedger: filterProfile(data.cashLedger),
        dividends: filterProfile(data.dividends),
        closedPositions: filterProfile(data.closedPositions),
        salaryConfigs: filterProfile(data.salaryConfigs),
        expenseCategories: filterProfile(data.expenseCategories),
        recommendations: filterProfile(data.recommendations),
      },
    });
  }

  // GET /api/v1/portfolio/analysis
  if (pathname === '/api/v1/portfolio/analysis' && req.method === 'GET') {
    if (!AuthMiddleware.hasScope(auth, 'read') && !AuthMiddleware.hasScope(auth, 'analyze')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: read or analyze required' }, 403);
    }

    const profileId = url.searchParams.get('profileId') || undefined;
    const rawCurrency = url.searchParams.get('currency')?.toUpperCase();
    const displayCurrency =
      rawCurrency === 'CZK' || rawCurrency === 'EUR' || rawCurrency === 'USD' || rawCurrency === 'GBP'
        ? (rawCurrency as CurrencyCode)
        : undefined;

    const analysis = await PortfolioAnalysisService.analyze(storage, userId, {
      profileId,
      displayCurrency,
    });

    return helpers.jsonResponse(req, analysis);
  }

  // POST /api/v1/import/statement
  if (pathname === '/api/v1/import/statement' && req.method === 'POST') {
    if (!AuthMiddleware.hasScope(auth, 'write')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: write required' }, 403);
    }

    const contentType = req.headers.get('Content-Type') || '';
    let fileName = '';
    let fileData: ArrayBuffer | Uint8Array | string = '';
    let profileId: string | undefined;
    let mode: ImportMode = 'replace_account';

    if (contentType.includes('multipart/form-data')) {
      const contentLengthHeader = Number(req.headers.get('Content-Length') || '0');
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_STATEMENT_FILE_BYTES + 1024 * 1024) {
        return helpers.jsonResponse(req, { error: 'File too large (max 10 MB)' }, 413);
      }
      const form = await req.formData();
      const file = form.get('file');
      if (!file || !(file instanceof File)) {
        return helpers.jsonResponse(req, { error: 'Missing multipart "file" field' }, 400);
      }
      if (file.size > MAX_STATEMENT_FILE_BYTES) {
        return helpers.jsonResponse(req, { error: 'File too large (max 10 MB)' }, 413);
      }
      fileName = file.name;
      fileData = await file.arrayBuffer();
      const rawProfile = form.get('profileId');
      if (typeof rawProfile === 'string' && rawProfile.trim()) {
        profileId = rawProfile.trim();
      }
      const rawMode = form.get('mode');
      if (rawMode === 'upsert_transactions' || rawMode === 'replace_account') {
        mode = rawMode;
      }
    } else {
      const rawBody = await helpers.readJsonWithLimit(req, MAX_STATEMENT_FILE_BYTES);
      const parsed = statementJsonSchema.safeParse(rawBody);
      if (!parsed.success) {
        return helpers.jsonResponse(
          req,
          { error: parsed.error.issues[0]?.message || 'Invalid statement payload' },
          400
        );
      }
      fileName = parsed.data.fileName;
      profileId = parsed.data.profileId;
      mode = parsed.data.mode;

      if (parsed.data.base64) {
        fileData = new Uint8Array(Buffer.from(parsed.data.base64, 'base64'));
      } else if (parsed.data.text) {
        fileData = parsed.data.text;
      } else {
        return helpers.jsonResponse(
          req,
          { error: 'Either "base64" or "text" must be provided' },
          400
        );
      }
    }

    try {
      const summary = await BrokerImportService.importStatement(storage, userId, {
        fileName,
        data: fileData,
        profileId,
        mode,
      });
      return helpers.jsonResponse(req, { success: true, ...summary }, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse broker statement';
      return helpers.jsonResponse(req, { error: msg }, 400);
    }
  }

  // POST /api/v1/transactions
  if (pathname === '/api/v1/transactions' && req.method === 'POST') {
    if (!AuthMiddleware.hasScope(auth, 'write')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: write required' }, 403);
    }

    const rawBody = await helpers.readJsonWithLimit(req, 2 * 1024 * 1024);
    const parsed = upsertTransactionsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return helpers.jsonResponse(
        req,
        { error: parsed.error.issues[0]?.message || 'Invalid transactions payload' },
        400
      );
    }

    const summary = await BrokerImportService.upsertTransactions(storage, userId, parsed.data);
    return helpers.jsonResponse(req, { success: true, ...summary }, 200);
  }

  // GET /api/v1/recommendations
  if (pathname === '/api/v1/recommendations' && req.method === 'GET') {
    if (!AuthMiddleware.hasScope(auth, 'read')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: read required' }, 403);
    }

    const profileId = url.searchParams.get('profileId') || undefined;
    const status = url.searchParams.get('status') as RecommendationStatus | null;
    const ticker = url.searchParams.get('ticker') || undefined;

    const recommendations = await RecommendationService.list(storage, userId, {
      profileId,
      status: status || undefined,
      ticker,
    });

    return helpers.jsonResponse(req, { recommendations, count: recommendations.length });
  }

  // POST /api/v1/recommendations
  if (pathname === '/api/v1/recommendations' && req.method === 'POST') {
    if (!AuthMiddleware.hasScope(auth, 'write') && !AuthMiddleware.hasScope(auth, 'analyze')) {
      return helpers.jsonResponse(req, { error: 'Insufficient scope: write or analyze required' }, 403);
    }

    const rawBody = await helpers.readJsonWithLimit(req, 512 * 1024);
    const parsed = batchRecommendationsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return helpers.jsonResponse(
        req,
        { error: parsed.error.issues[0]?.message || 'Invalid recommendation payload' },
        400
      );
    }

    const items = 'recommendations' in parsed.data ? parsed.data.recommendations : [parsed.data];
    const result = await RecommendationService.createBatch(storage, userId, items);

    return helpers.jsonResponse(
      req,
      {
        success: true,
        recommendations: result.created,
        revision: result.revision,
      },
      201
    );
  }

  // PATCH / DELETE /api/v1/recommendations/:id
  if (pathname.startsWith('/api/v1/recommendations/')) {
    const id = pathname.slice('/api/v1/recommendations/'.length).trim();
    if (!id) {
      return helpers.jsonResponse(req, { error: 'Missing recommendation id' }, 400);
    }

    if (req.method === 'PATCH') {
      if (!AuthMiddleware.hasScope(auth, 'write')) {
        return helpers.jsonResponse(req, { error: 'Insufficient scope: write required' }, 403);
      }
      const rawBody = await helpers.readJsonWithLimit(req, 32 * 1024);
      const parsed = updateRecommendationStatusSchema.safeParse(rawBody);
      if (!parsed.success) {
        return helpers.jsonResponse(
          req,
          { error: parsed.error.issues[0]?.message || 'Invalid status' },
          400
        );
      }

      const result = await RecommendationService.updateStatus(
        storage,
        userId,
        id,
        parsed.data.status
      );
      if (!result.recommendation) {
        return helpers.jsonResponse(req, { error: 'Recommendation not found' }, 404);
      }
      return helpers.jsonResponse(req, {
        success: true,
        recommendation: result.recommendation,
        revision: result.revision,
      });
    }

    if (req.method === 'DELETE') {
      if (!AuthMiddleware.hasScope(auth, 'write')) {
        return helpers.jsonResponse(req, { error: 'Insufficient scope: write required' }, 403);
      }
      const result = await RecommendationService.remove(storage, userId, id);
      if (!result.deleted) {
        return helpers.jsonResponse(req, { error: 'Recommendation not found' }, 404);
      }
      return helpers.jsonResponse(req, { success: true, revision: result.revision });
    }
  }

  return null;
}
