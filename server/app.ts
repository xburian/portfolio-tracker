import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  initStorage,
  StorageAdapter,
  StorageUnavailableError,
} from './storage/index.js';
import { AuthMiddleware } from './auth/authMiddleware.js';
import { ApiKeyService } from './auth/apiKeyService.js';
import { AuthError, AuthService } from './auth/authService.js';
import {
  ACCESS_TOKEN_EXPIRY_SECONDS,
  REFRESH_TOKEN_EXPIRY_SECONDS,
} from './auth/jwtService.js';
import { AuthContext } from './auth/types.js';
import {
  PORTFOLIO_COLLECTIONS,
  PortfolioCollection,
  PortfolioRepo,
  RevisionConflictError,
} from './services/portfolioRepo.js';
import { handleV1Request } from './routes/v1Router.js';
import { handleMcpRequest } from './mcp/mcpRouter.js';

export { PORTFOLIO_COLLECTIONS, type PortfolioCollection };

const syncPreferencesSchema = z
  .object({
    displayCurrency: z.enum(['CZK', 'EUR', 'USD']).optional(),
    activeProfileId: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();

const syncPayloadSchema = z.object({
  data: z
    .object({
      profiles: z.array(z.record(z.unknown())).optional(),
      accounts: z.array(z.record(z.unknown())).optional(),
      holdings: z.array(z.record(z.unknown())).optional(),
      lots: z.array(z.record(z.unknown())).optional(),
      clusters: z.array(z.record(z.unknown())).optional(),
      rules: z.array(z.record(z.unknown())).optional(),
      cashLedger: z.array(z.record(z.unknown())).optional(),
      dividends: z.array(z.record(z.unknown())).optional(),
      closedPositions: z.array(z.record(z.unknown())).optional(),
      salaryConfigs: z.array(z.record(z.unknown())).optional(),
      expenseCategories: z.array(z.record(z.unknown())).optional(),
      recommendations: z.array(z.record(z.unknown())).optional(),
    })
    .strict()
    .optional(),
  preferences: syncPreferencesSchema.optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
});

const MAX_SYNC_BYTES = 2 * 1024 * 1024; // 2 MB
const EPHEMERAL_DEMO_PASSWORD = randomBytes(24).toString('base64url');
const MAX_PDF_BODY_BYTES = Math.floor(4.2 * 1024 * 1024); // ~3 MB decoded PDF
const MAX_PDF_DECODED_BYTES = 3 * 1024 * 1024;
const MAX_AUTH_BODY_BYTES = 64 * 1024;
const MAX_QUOTE_SYMBOLS = 50;
const SYMBOL_REGEX = /^[A-Z0-9.\-^=]{1,20}$/;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

class HttpError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function getClientIp(req: Request): string {
  const vercelFwd = req.headers.get('x-vercel-forwarded-for');
  if (vercelFwd) return vercelFwd.split(',')[0].trim();
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return 'local';
}

function getAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function isOriginAllowed(origin: string, req: Request): boolean {
  if (!origin || origin === 'null') return false;
  const allowlist = getAllowedOrigins();
  if (allowlist.has(origin)) return true;

  try {
    const reqUrl = new URL(req.url);
    const forwardedHost = req.headers.get('x-forwarded-host') || req.headers.get('host');
    const forwardedProto = req.headers.get('x-forwarded-proto') || reqUrl.protocol.replace(':', '');
    if (forwardedHost && origin === `${forwardedProto}://${forwardedHost}`) {
      return true;
    }
    if (origin === reqUrl.origin) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

function buildSecurityHeaders(req: Request): Headers {
  const headers = new Headers({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store',
  });

  const origin = req.headers.get('Origin');
  if (origin && isOriginAllowed(origin, req)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set('Vary', 'Origin');
  }

  return headers;
}

function jsonResponse(
  req: Request,
  data: unknown,
  status = 200,
  extraCookies: string[] = []
): Response {
  const headers = buildSecurityHeaders(req);
  headers.set('Content-Type', 'application/json');
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function hasForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 16 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeys(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return true;
    }
    const prop = (value as Record<string, unknown>)[key];
    if (hasForbiddenKeys(prop, depth + 1)) {
      return true;
    }
  }
  return false;
}

async function readJsonWithLimit(req: Request, maxBytes: number): Promise<unknown> {
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new HttpError('Payload too large', 413);
  }
  const text = new TextDecoder().decode(buf);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError('Invalid JSON payload', 400);
  }
  if (hasForbiddenKeys(parsed)) {
    throw new HttpError('Invalid object keys in payload', 400);
  }
  return parsed;
}

function enforceCsrfOnMutation(req: Request): Response | null {
  const method = req.method.toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE' && method !== 'PATCH') {
    return null;
  }

  const origin = req.headers.get('Origin');
  if (origin !== null) {
    if (origin === 'null' || !isOriginAllowed(origin, req)) {
      return jsonResponse(req, { error: 'Forbidden cross-origin request' }, 403);
    }
  }

  const secFetchSite = req.headers.get('Sec-Fetch-Site');
  if (secFetchSite === 'cross-site') {
    if (!origin || !getAllowedOrigins().has(origin)) {
      return jsonResponse(req, { error: 'Cross-site request blocked' }, 403);
    }
  }

  const hasCustomHeader = Boolean(req.headers.get('X-Requested-With'));
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  const hasBearer = Boolean(authHeader && authHeader.startsWith('Bearer '));
  if (!hasCustomHeader && !hasBearer) {
    return jsonResponse(req, { error: 'Missing CSRF protection header' }, 403);
  }

  return null;
}

async function enforceRateLimit(
  storage: StorageAdapter,
  key: string,
  limit: number,
  windowSeconds: number
): Promise<void> {
  const count = await storage.incrWithTtl(`ratelimit:${key}`, windowSeconds);
  if (count > limit) {
    throw new HttpError('Příliš mnoho požadavků, zkuste to později.', 429);
  }
}

export function isSampleFilesEnabled(): boolean {
  if (process.env.ENABLE_SAMPLE_FILES !== 'true') return false;
  const sampleDir = join(process.cwd(), 'sample_data');
  return existsSync(sampleDir);
}

async function fetchYahooChartHistory(
  symbol: string,
  range: string,
  interval: string
): Promise<Record<string, unknown> | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);

    if (!res.ok) return null;

    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: Record<string, any>;
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
      };
    };

    const result = json.chart?.result?.[0];
    const meta = result?.meta;
    const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
    const closes = Array.isArray(result?.indicators?.quote?.[0]?.close)
      ? result.indicators.quote[0].close
      : [];

    if (!meta || timestamps.length === 0 || closes.length === 0) return null;

    const previousClose = Number(
      meta.chartPreviousClose ?? meta.previousClose ?? meta.regularMarketPrice ?? 0
    );

    return {
      symbol,
      currency: String(meta.currency || 'USD').toUpperCase(),
      previousClose,
      timestamps,
      closes,
    };
  } catch {
    return null;
  }
}

function parseValidatedSymbols(url: URL): { symbols: string[] } | { error: string } {
  const symbolsParam = url.searchParams.get('symbols') || '';
  const rawSymbols = symbolsParam
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  if (rawSymbols.length === 0) {
    return { error: 'Missing symbols parameter' };
  }

  const uniqueSymbols = Array.from(new Set(rawSymbols));
  if (uniqueSymbols.length > MAX_QUOTE_SYMBOLS) {
    return { error: `Too many symbols (max ${MAX_QUOTE_SYMBOLS})` };
  }
  for (const sym of uniqueSymbols) {
    if (!SYMBOL_REGEX.test(sym)) {
      return { error: `Invalid symbol format: ${sym}` };
    }
  }

  return { symbols: uniqueSymbols };
}

async function fetchYahooQuote(symbol: string): Promise<Record<string, unknown> | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);

    if (!res.ok) return null;

    const json = (await res.json()) as {
      chart?: { result?: Array<{ meta?: Record<string, any> }> };
    };
    const meta = json.chart?.result?.[0]?.meta;
    if (!meta || meta.regularMarketPrice === undefined) return null;

    const price = Number(meta.regularMarketPrice);
    const previousClose = Number(meta.chartPreviousClose ?? meta.previousClose ?? price);
    const change = price - previousClose;
    const changePercent = previousClose !== 0 ? (change / previousClose) * 100 : 0;

    return {
      symbol,
      price,
      currency: String(meta.currency || 'USD').toUpperCase(),
      previousClose,
      change,
      changePercent,
      marketState: meta.tradingPeriods?.post ? 'CLOSED' : 'REGULAR',
      timestamp: Date.now(),
      name: meta.shortName || meta.longName || symbol,
      fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
      fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    };
  } catch {
    return null;
  }
}

async function fetchFrankfurterRates(storage: StorageAdapter): Promise<Record<string, number>> {
  const cachedRaw = await storage.get('cache:fx:EUR');
  if (cachedRaw) {
    try {
      return JSON.parse(cachedRaw) as Record<string, number>;
    } catch {
      // ignore corrupted cache
    }
  }

  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=EUR', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const data = (await res.json()) as { rates?: Record<string, number> };
      if (data.rates) {
        const rates: Record<string, number> = { ...data.rates, EUR: 1.0 };
        await storage.set('cache:fx:EUR', JSON.stringify(rates), 3600);
        return rates;
      }
    }
  } catch {
    // fallback below
  }

  return { EUR: 1.0, CZK: 25.25, USD: 1.085, GBP: 0.855 };
}

export interface ApiDeps {
  storage?: StorageAdapter;
  pathnameOverride?: string;
}

export async function handleApiRequest(req: Request, deps?: ApiDeps): Promise<Response> {
  const url = new URL(req.url);
  const pathname = deps?.pathnameOverride || url.pathname;

  // 1. CORS Preflight
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin');
    if (origin && !isOriginAllowed(origin, req)) {
      return new Response(null, { status: 403, headers: buildSecurityHeaders(req) });
    }
    const headers = buildSecurityHeaders(req);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    headers.set(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With'
    );
    return new Response(null, { status: 204, headers });
  }

  // 2. Public Health Endpoint (minimal, zero DB/version/key leaks)
  if (pathname === '/api/health' && req.method === 'GET') {
    return jsonResponse(req, { status: 'ok' });
  }

  // 3. CSRF enforcement for all mutating requests
  const csrfError = enforceCsrfOnMutation(req);
  if (csrfError) return csrfError;

  try {
    const storage = deps?.storage || (await initStorage());
    const authService = new AuthService(storage);
    const ip = getClientIp(req);

    // 4. Public Authentication Endpoints
    if (pathname === '/api/auth/capabilities' && req.method === 'GET') {
      const storageStatus = await storage.getStatus();
      return jsonResponse(req, {
        demoLoginAvailable: storageStatus.type === 'memory',
      });
    }

    if (pathname === '/api/auth/demo' && req.method === 'POST') {
      await enforceRateLimit(storage, `demo:${ip}`, 15, 900);
      const storageStatus = await storage.getStatus();
      if (storageStatus.type !== 'memory') {
        return jsonResponse(
          req,
          { error: 'Demo přihlášení je dostupné pouze v lokálním režimu bez databáze.' },
          403
        );
      }

      const demoEmail = 'demo@local.dev';
      const demoPass = EPHEMERAL_DEMO_PASSWORD;
      const meta = { userAgent: req.headers.get('User-Agent') || undefined, ip };

      let result;
      try {
        result = await authService.login({ email: demoEmail, password: demoPass }, meta);
      } catch {
        result = await authService.register(
          { email: demoEmail, password: demoPass, name: 'Demo Host' },
          meta
        );
      }

      const cookies = AuthMiddleware.createCookieHeaders(
        {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
        },
        req
      );
      return jsonResponse(
        req,
        {
          user: result.user,
          accessToken: result.tokens.accessToken,
          expiresIn: result.tokens.expiresIn,
        },
        200,
        cookies
      );
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      await enforceRateLimit(storage, `register:${ip}`, 20, 3600);
      const body = (await readJsonWithLimit(req, MAX_AUTH_BODY_BYTES)) as Record<string, unknown>;
      const result = await authService.register(
        {
          email: typeof body.email === 'string' ? body.email : '',
          password: typeof body.password === 'string' ? body.password : '',
          name: typeof body.name === 'string' ? body.name : undefined,
        },
        { userAgent: req.headers.get('User-Agent') || undefined, ip }
      );

      const cookies = AuthMiddleware.createCookieHeaders(
        {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
        },
        req
      );
      return jsonResponse(
        req,
        {
          user: result.user,
          accessToken: result.tokens.accessToken,
          expiresIn: result.tokens.expiresIn,
        },
        201,
        cookies
      );
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = (await readJsonWithLimit(req, MAX_AUTH_BODY_BYTES)) as Record<string, unknown>;
      const emailKey = typeof body.email === 'string' ? body.email.trim().toLowerCase() : 'unknown';
      await enforceRateLimit(storage, `login:${ip}:${emailKey}`, 10, 900);

      const result = await authService.login(
        {
          email: typeof body.email === 'string' ? body.email : '',
          password: typeof body.password === 'string' ? body.password : '',
        },
        { userAgent: req.headers.get('User-Agent') || undefined, ip }
      );

      const cookies = AuthMiddleware.createCookieHeaders(
        {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
        },
        req
      );
      return jsonResponse(
        req,
        {
          user: result.user,
          accessToken: result.tokens.accessToken,
          expiresIn: result.tokens.expiresIn,
        },
        200,
        cookies
      );
    }

    if (pathname === '/api/auth/refresh' && req.method === 'POST') {
      await enforceRateLimit(storage, `refresh:${ip}`, 30, 900);
      const refreshToken = AuthMiddleware.extractRefreshToken(req);
      if (!refreshToken) {
        const clearCookies = AuthMiddleware.createCookieHeaders({ clear: true }, req);
        return jsonResponse(req, { error: 'Missing refresh token' }, 401, clearCookies);
      }

      try {
        const result = await authService.rotateRefreshToken(refreshToken, {
          userAgent: req.headers.get('User-Agent') || undefined,
          ip,
        });
        const cookies = AuthMiddleware.createCookieHeaders(
          {
            accessToken: result.tokens.accessToken,
            refreshToken: result.tokens.refreshToken,
          },
          req
        );
        return jsonResponse(
          req,
          {
            user: result.user,
            accessToken: result.tokens.accessToken,
            expiresIn: result.tokens.expiresIn,
          },
          200,
          cookies
        );
      } catch (err) {
        const clearCookies = AuthMiddleware.createCookieHeaders({ clear: true }, req);
        const message = err instanceof Error ? err.message : 'Neplatný refresh token';
        return jsonResponse(req, { error: message }, 401, clearCookies);
      }
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const refreshToken = AuthMiddleware.extractRefreshToken(req);
      const accessPayload = await AuthMiddleware.authenticate(req, storage);
      await authService.logout(refreshToken, accessPayload);
      const clearCookies = AuthMiddleware.createCookieHeaders({ clear: true }, req);
      return jsonResponse(req, { success: true }, 200, clearCookies);
    }

    // 5. Default-Deny Authentication Gate for ALL other /api/* routes
    const authPayload: AuthContext | null = await AuthMiddleware.authenticate(req, storage);
    if (!authPayload) {
      return jsonResponse(req, { error: 'Unauthorized' }, 401);
    }
    const userId = authPayload.sub;

    // 5b. External REST API v1 & Streamable HTTP MCP Endpoint
    if (pathname.startsWith('/api/v1/')) {
      const v1Res = await handleV1Request(req, pathname, url, authPayload, storage, {
        jsonResponse,
        readJsonWithLimit,
        enforceRateLimit,
      });
      if (v1Res) return v1Res;
    }

    if (pathname === '/api/mcp') {
      return await handleMcpRequest(req, authPayload, storage, {
        jsonResponse,
        readJsonWithLimit,
        enforceRateLimit,
      });
    }

    // 5c. Personal Access Token (API Key) Management (JWT sessions only)
    if (pathname === '/api/auth/api-keys' || pathname.startsWith('/api/auth/api-keys/')) {
      if (authPayload.authType !== 'jwt') {
        return jsonResponse(req, { error: 'API key management requires a web JWT session' }, 403);
      }
      const apiKeyService = new ApiKeyService(storage);

      if (pathname === '/api/auth/api-keys' && req.method === 'GET') {
        const keys = await apiKeyService.listKeys(userId);
        return jsonResponse(req, { keys });
      }

      if (pathname === '/api/auth/api-keys' && req.method === 'POST') {
        const body = (await readJsonWithLimit(req, 16 * 1024)) as Record<string, unknown>;
        try {
          const created = await apiKeyService.createKey(userId, {
            name: typeof body.name === 'string' ? body.name : '',
            scopes: Array.isArray(body.scopes)
              ? (body.scopes as Array<'read' | 'write' | 'analyze'>)
              : undefined,
            expiresInDays:
              typeof body.expiresInDays === 'number' ? body.expiresInDays : undefined,
          });
          return jsonResponse(req, created, 201);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Nepodařilo se vytvořit API klíč';
          return jsonResponse(req, { error: msg }, 400);
        }
      }

      if (pathname.startsWith('/api/auth/api-keys/') && req.method === 'DELETE') {
        const keyId = pathname.slice('/api/auth/api-keys/'.length).trim();
        if (!keyId) {
          return jsonResponse(req, { error: 'Missing keyId' }, 400);
        }
        const revoked = await apiKeyService.revokeKey(userId, keyId);
        if (!revoked) {
          return jsonResponse(req, { error: 'API key not found' }, 404);
        }
        return jsonResponse(req, { success: true });
      }
    }

    // 6. Authenticated Routes
    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = await authService.getUserById(userId);
      if (!user) {
        return jsonResponse(req, { error: 'User not found' }, 401);
      }
      return jsonResponse(req, { user: authService.toPublicUser(user) });
    }

    if (pathname === '/api/auth/status' && req.method === 'GET') {
      const [status, metaRaw] = await Promise.all([
        storage.getStatus(),
        storage.get(`portfolio:${userId}:meta`),
      ]);
      let meta: { syncedAt?: string; counts?: Record<string, number> } | null = null;
      if (metaRaw) {
        try {
          meta = JSON.parse(metaRaw);
        } catch {
          meta = null;
        }
      }
      const counts = meta?.counts || {};
      const portfolioKeysCount = Object.keys(counts).length;

      return jsonResponse(req, {
        storage: status,
        entityBreakdown: counts,
        portfolioKeysCount,
        syncedAt: meta?.syncedAt || null,
        sampleFilesAvailable: isSampleFilesEnabled(),
        auth: {
          accessTokenExpirySeconds: ACCESS_TOKEN_EXPIRY_SECONDS,
          refreshTokenExpirySeconds: REFRESH_TOKEN_EXPIRY_SECONDS,
          algorithm: 'HS256',
        },
      });
    }

    if (pathname === '/api/sync/status' && req.method === 'GET') {
      const meta = await PortfolioRepo.getMeta(storage, userId);
      return jsonResponse(req, {
        revision: meta?.revision ?? 0,
        syncedAt: meta?.syncedAt || null,
      });
    }

    if (pathname === '/api/sync' && req.method === 'GET') {
      const loaded = await PortfolioRepo.load(storage, userId);
      return jsonResponse(req, {
        success: true,
        userId,
        hasData: loaded.hasData,
        data: loaded.data,
        preferences: loaded.preferences,
        meta: loaded.meta,
      });
    }

    if (pathname === '/api/sync' && req.method === 'POST') {
      const rawBody = await readJsonWithLimit(req, MAX_SYNC_BYTES);
      const parsed = syncPayloadSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse(
          req,
          { error: parsed.error.issues[0]?.message || 'Neplatný formát synchronizace' },
          400
        );
      }

      try {
        const meta = await PortfolioRepo.save(
          storage,
          userId,
          (parsed.data.data || {}) as Partial<import('./services/portfolioRepo.js').PortfolioDataMap>,
          {
            preferences: parsed.data.preferences,
            expectedRevision: parsed.data.expectedRevision,
          }
        );

        return jsonResponse(req, {
          success: true,
          userId,
          syncedAt: meta.syncedAt,
          revision: meta.revision,
          counts: meta.counts,
        });
      } catch (err) {
        if (err instanceof RevisionConflictError) {
          return jsonResponse(
            req,
            { error: err.message, currentRevision: err.currentRevision },
            409
          );
        }
        throw err;
      }
    }

    if (pathname === '/api/sync' && req.method === 'DELETE') {
      const keys = [
        ...PORTFOLIO_COLLECTIONS.map((col) => `portfolio:${userId}:${col}`),
        `portfolio:${userId}:preferences`,
        `portfolio:${userId}:meta`,
      ];
      await storage.delMany(keys);
      return jsonResponse(req, {
        success: true,
        userId,
        deletedKeysCount: keys.length,
      });
    }

    if (pathname === '/api/storage/inspect' && req.method === 'GET') {
      const [status, ...values] = await Promise.all([
        storage.getStatus(),
        storage.get(`portfolio:${userId}:meta`),
        storage.get(`portfolio:${userId}:preferences`),
        ...PORTFOLIO_COLLECTIONS.map((col) => storage.get(`portfolio:${userId}:${col}`)),
      ]);

      const entityBreakdown: Record<string, number> = {};
      const presentKeys: string[] = [];

      const metaRaw = values[0] as string | null;
      const prefsRaw = values[1] as string | null;
      if (metaRaw) presentKeys.push(`portfolio:${userId}:meta`);
      if (prefsRaw) presentKeys.push(`portfolio:${userId}:preferences`);

      PORTFOLIO_COLLECTIONS.forEach((col, idx) => {
        const raw = values[idx + 2] as string | null;
        if (raw) {
          presentKeys.push(`portfolio:${userId}:${col}`);
          try {
            const parsed = JSON.parse(raw);
            entityBreakdown[col] = Array.isArray(parsed) ? parsed.length : 1;
          } catch {
            entityBreakdown[col] = 0;
          }
        }
      });

      return jsonResponse(req, {
        storage: status,
        totalKeys: presentKeys.length,
        authKeysCount: 1,
        portfolioKeysCount: presentKeys.length,
        entityBreakdown,
        keys: presentKeys,
      });
    }

    if (pathname === '/api/quotes' && req.method === 'GET') {
      const parsedSymbols = parseValidatedSymbols(url);
      if ('error' in parsedSymbols) {
        return jsonResponse(req, { error: parsedSymbols.error }, 400);
      }
      const uniqueSymbols = parsedSymbols.symbols;

      const cacheKeys: string[] = uniqueSymbols.map((s: string) => `cache:quote:${s}`);
      const cachedValues = await storage.mget(cacheKeys);
      const results: Record<string, unknown> = {};
      const missingSymbols: string[] = [];

      uniqueSymbols.forEach((sym: string, idx: number) => {
        const raw = cachedValues[idx];
        if (raw) {
          try {
            results[sym] = JSON.parse(raw);
            return;
          } catch {
            // refetch
          }
        }
        missingSymbols.push(sym);
      });

      if (missingSymbols.length > 0) {
        const toCache: Array<{ key: string; value: string; ttlSeconds: number }> = [];
        const CHUNK_SIZE = 5;
        for (let i = 0; i < missingSymbols.length; i += CHUNK_SIZE) {
          const chunk = missingSymbols.slice(i, i + CHUNK_SIZE);
          await Promise.allSettled(
            chunk.map(async (sym) => {
              const quote = await fetchYahooQuote(sym);
              if (quote) {
                results[sym] = quote;
                toCache.push({
                  key: `cache:quote:${sym}`,
                  value: JSON.stringify(quote),
                  ttlSeconds: 900,
                });
              } else {
                results[sym] = null;
              }
            })
          );
        }
        if (toCache.length > 0) {
          await storage.mset(toCache).catch(() => {});
        }
      }

      return jsonResponse(req, { quotes: results, timestamp: Date.now() });
    }

    if (pathname === '/api/quotes/history' && req.method === 'GET') {
      const parsedSymbols = parseValidatedSymbols(url);
      if ('error' in parsedSymbols) {
        return jsonResponse(req, { error: parsedSymbols.error }, 400);
      }
      const uniqueSymbols = parsedSymbols.symbols;

      const allowedRanges = new Set(['1d', '5d']);
      const allowedIntervals = new Set(['5m', '15m', '30m', '1h']);
      const range = url.searchParams.get('range') || '5d';
      const interval = url.searchParams.get('interval') || '15m';

      if (!allowedRanges.has(range)) {
        return jsonResponse(req, { error: 'Invalid range (allowed: 1d, 5d)' }, 400);
      }
      if (!allowedIntervals.has(interval)) {
        return jsonResponse(req, { error: 'Invalid interval (allowed: 5m, 15m, 30m, 1h)' }, 400);
      }

      const cacheKeys = uniqueSymbols.map((s) => `cache:chart:${s}:${range}:${interval}`);
      const cachedValues = await storage.mget(cacheKeys);
      const results: Record<string, unknown> = {};
      const missingSymbols: string[] = [];

      uniqueSymbols.forEach((sym, idx) => {
        const raw = cachedValues[idx];
        if (raw) {
          try {
            results[sym] = JSON.parse(raw);
            return;
          } catch {
            // refetch
          }
        }
        missingSymbols.push(sym);
      });

      if (missingSymbols.length > 0) {
        const toCache: Array<{ key: string; value: string; ttlSeconds: number }> = [];
        const CHUNK_SIZE = 5;
        for (let i = 0; i < missingSymbols.length; i += CHUNK_SIZE) {
          const chunk = missingSymbols.slice(i, i + CHUNK_SIZE);
          await Promise.allSettled(
            chunk.map(async (sym) => {
              const series = await fetchYahooChartHistory(sym, range, interval);
              if (series) {
                results[sym] = series;
                toCache.push({
                  key: `cache:chart:${sym}:${range}:${interval}`,
                  value: JSON.stringify(series),
                  ttlSeconds: 300,
                });
              } else {
                results[sym] = null;
              }
            })
          );
        }
        if (toCache.length > 0) {
          await storage.mset(toCache).catch(() => {});
        }
      }

      return jsonResponse(req, { series: results, timestamp: Date.now() });
    }

    if (pathname === '/api/fx' && req.method === 'GET') {
      const rates = await fetchFrankfurterRates(storage);
      return jsonResponse(req, { base: 'EUR', rates, timestamp: Date.now() });
    }

    if (pathname === '/api/benchmarks' && req.method === 'GET') {
      return jsonResponse(req, {
        timestamp: Date.now(),
        SP500: { YTD: 18.4, '1Y': 17.4, '3Y': 69.7, '5Y': 78.6, ALL: 95.0 },
        ALL_WORLD: { YTD: 16.1, '1Y': 15.2, '3Y': 48.3, '5Y': 62.5, ALL: 75.0 },
        GOLD: { YTD: 29.8, '1Y': 38.4, '3Y': 54.6, '5Y': 64.2, ALL: 72.0 },
      });
    }

    if (pathname === '/api/sample-files' && req.method === 'GET') {
      if (!isSampleFilesEnabled()) {
        return jsonResponse(req, { files: [], available: false });
      }
      const sampleDir = resolve(process.cwd(), 'sample_data');
      const files: Array<{ name: string; base64: string; size: number }> = [];
      for (const f of readdirSync(sampleDir)) {
        if (f.endsWith('.xlsx') || f.endsWith('.csv')) {
          const fullPath = resolve(sampleDir, f);
          if (!fullPath.startsWith(sampleDir + sep)) continue;
          const stat = lstatSync(fullPath);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const buf = readFileSync(fullPath);
          files.push({
            name: f,
            base64: buf.toString('base64'),
            size: buf.length,
          });
        }
      }
      return jsonResponse(req, { files, available: files.length > 0 });
    }

    if (pathname === '/api/parse-pdf' && req.method === 'POST') {
      await enforceRateLimit(storage, `parse-pdf:${ip}`, 20, 900);
      const body = (await readJsonWithLimit(req, MAX_PDF_BODY_BYTES)) as Record<string, unknown>;
      if (typeof body.base64 !== 'string' || body.base64.length === 0) {
        return jsonResponse(req, { error: 'Missing base64 data' }, 400);
      }
      const normalizedBase64 = body.base64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]+=*$/.test(normalizedBase64)) {
        return jsonResponse(req, { error: 'Invalid base64 encoding' }, 400);
      }

      const buf = Buffer.from(normalizedBase64, 'base64');
      if (buf.byteLength === 0 || buf.byteLength > MAX_PDF_DECODED_BYTES) {
        return jsonResponse(req, { error: 'PDF payload size out of bounds (max 3 MB)' }, 413);
      }
      if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        return jsonResponse(req, { error: 'Invalid PDF header' }, 400);
      }

      try {
        const { extractText } = await import('unpdf');
        const result = await extractText(new Uint8Array(buf), { mergePages: true });
        return jsonResponse(req, { text: result.text, pages: result.totalPages });
      } catch {
        return jsonResponse(req, { error: 'Failed to parse PDF document' }, 400);
      }
    }

    return jsonResponse(req, { error: 'Not found' }, 404);
  } catch (err: unknown) {
    if (err instanceof AuthError || err instanceof HttpError) {
      return jsonResponse(req, { error: err.message }, err.status);
    }
    if (err instanceof StorageUnavailableError) {
      return jsonResponse(req, { error: err.message }, 503);
    }
    console.error('[API] Unhandled error:', err);
    return jsonResponse(req, { error: 'Internal server error' }, 500);
  }
}
