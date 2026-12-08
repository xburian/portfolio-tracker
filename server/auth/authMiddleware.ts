import { StorageAdapter } from '../storage/storageAdapter.js';
import { ApiKeyService, PAT_PREFIX } from './apiKeyService.js';
import {
  ACCESS_TOKEN_EXPIRY_SECONDS,
  JwtService,
  REFRESH_TOKEN_EXPIRY_SECONDS,
} from './jwtService.js';
import { ApiKeyScope, AuthContext } from './types.js';

export const ACCESS_COOKIE_NAME = 'access_token';
export const REFRESH_COOKIE_NAME = 'pt_refresh_token';
export const LEGACY_REFRESH_COOKIE_NAME = 'refresh_token';

export class AuthMiddleware {
  static parseCookies(cookieHeader?: string | null): Record<string, string> {
    if (!cookieHeader) return {};
    const cookies: Record<string, string> = {};
    const pairs = cookieHeader.split(';');

    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx > -1) {
        const key = pair.substring(0, idx).trim();
        const val = pair.substring(idx + 1).trim();
        // RFC 6265: keep first occurrence (most specific Path appears first)
        if (!key || Object.prototype.hasOwnProperty.call(cookies, key)) continue;
        try {
          cookies[key] = decodeURIComponent(val);
        } catch {
          cookies[key] = val;
        }
      }
    }
    return cookies;
  }

  static extractAccessToken(req: Request): string | null {
    const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7).trim();
      return token || null;
    }

    const cookies = this.parseCookies(req.headers.get('Cookie'));
    return cookies[ACCESS_COOKIE_NAME] || null;
  }

  static extractRefreshToken(req: Request): string | null {
    const cookies = this.parseCookies(req.headers.get('Cookie'));
    return cookies[REFRESH_COOKIE_NAME] || null;
  }

  static async authenticate(req: Request, storage?: StorageAdapter): Promise<AuthContext | null> {
    const token = this.extractAccessToken(req);
    if (!token) return null;

    if (token.startsWith(PAT_PREFIX)) {
      if (!storage) return null;
      const apiKeyService = new ApiKeyService(storage);
      const record = await apiKeyService.verifyToken(token);
      if (!record) return null;

      return {
        sub: record.userId,
        email: '',
        name: `API Key: ${record.name}`,
        role: 'user',
        profileId: '',
        jti: `pat:${record.keyId}`,
        authType: 'pat',
        scopes: record.scopes,
        keyId: record.keyId,
      };
    }

    const payload = await JwtService.verifyAccessToken(token);
    if (!payload) return null;

    if (storage) {
      const [revokedJti, revokedBefore] = await storage.mget([
        `revoked_jti:${payload.jti}`,
        `user_revoked_before:${payload.sub}`,
      ]);
      if (revokedJti !== null) {
        return null;
      }
      if (revokedBefore !== null && (payload.iat ?? 0) <= Number(revokedBefore)) {
        return null;
      }
    }

    return {
      ...payload,
      authType: 'jwt',
    };
  }

  static hasScope(auth: AuthContext, requiredScope: ApiKeyScope): boolean {
    if (auth.authType === 'jwt') return true;
    return Array.isArray(auth.scopes) && auth.scopes.includes(requiredScope);
  }

  private static shouldUseSecureCookie(req?: Request): boolean {
    if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
      return true;
    }
    if (req) {
      const proto = req.headers.get('x-forwarded-proto');
      if (proto === 'https') return true;
      try {
        if (new URL(req.url).protocol === 'https:') return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  static createCookieHeaders(
    tokens?: { accessToken?: string; refreshToken?: string; clear?: boolean },
    req?: Request
  ): string[] {
    const secure = this.shouldUseSecureCookie(req) ? '; Secure' : '';
    const sameSite = 'SameSite=Lax';
    const headers: string[] = [];

    if (tokens?.clear) {
      headers.push(`${ACCESS_COOKIE_NAME}=; Path=/; HttpOnly; ${sameSite}; Max-Age=0${secure}`);
      headers.push(`${REFRESH_COOKIE_NAME}=; Path=/api/auth; HttpOnly; ${sameSite}; Max-Age=0${secure}`);
      headers.push(`${LEGACY_REFRESH_COOKIE_NAME}=; Path=/; HttpOnly; ${sameSite}; Max-Age=0${secure}`);
      return headers;
    }

    if (tokens?.accessToken) {
      headers.push(
        `${ACCESS_COOKIE_NAME}=${tokens.accessToken}; Path=/; HttpOnly; ${sameSite}; Max-Age=${ACCESS_TOKEN_EXPIRY_SECONDS}${secure}`
      );
    }

    if (tokens?.refreshToken) {
      headers.push(
        `${REFRESH_COOKIE_NAME}=${tokens.refreshToken}; Path=/api/auth; HttpOnly; ${sameSite}; Max-Age=${REFRESH_TOKEN_EXPIRY_SECONDS}${secure}`
      );
      // Clear any stale legacy cookie from Path=/ so browsers never send duplicates
      headers.push(`${LEGACY_REFRESH_COOKIE_NAME}=; Path=/; HttpOnly; ${sameSite}; Max-Age=0${secure}`);
    }

    return headers;
  }
}
