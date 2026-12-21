import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { JwtAccessPayload, RefreshTokenRecord, User } from './types.js';

export const ACCESS_TOKEN_EXPIRY_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_EXPIRY_SECONDS = 7 * 24 * 60 * 60; // 7 days

export const JWT_ISSUER = 'portfolio-tracker';
export const JWT_AUDIENCE = 'portfolio-tracker-web';

const DEV_FALLBACK_SECRET = 'dev-only-local-ephemeral-secret-not-for-production-use-2026';
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'portfolio-tracker-jwt-secret-key-dev-and-prod-2026',
  'your-secure-jwt-secret-key-change-in-production',
  DEV_FALLBACK_SECRET,
]);

function isProductionRuntime(): boolean {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

export function getJwtSecretKey(): Uint8Array {
  const configured = process.env.JWT_SECRET?.trim();
  if (process.env.VERCEL === '1') {
    if (!configured || configured.length < 32 || KNOWN_PLACEHOLDER_SECRETS.has(configured)) {
      throw new Error('JWT_SECRET must be configured with a unique >= 32 character secret in production');
    }
    return new TextEncoder().encode(configured);
  }
  if (!configured && isProductionRuntime()) {
    console.warn('[Auth] JWT_SECRET not set; using ephemeral fallback secret.');
  }
  return new TextEncoder().encode(configured || DEV_FALLBACK_SECRET);
}

export class JwtService {
  static async generateAccessToken(user: User): Promise<string> {
    const jti = randomUUID();
    return await new SignJWT({
      email: user.email,
      name: user.name,
      role: user.role,
      profileId: user.profileId,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setSubject(user.id)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_EXPIRY_SECONDS}s`)
      .sign(getJwtSecretKey());
  }

  static async verifyAccessToken(token: string): Promise<JwtAccessPayload | null> {
    try {
      const { payload } = await jwtVerify(token, getJwtSecretKey(), {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (!payload.sub || typeof payload.sub !== 'string') return null;
      if (!payload.jti || typeof payload.jti !== 'string') return null;

      return {
        sub: payload.sub,
        email: String(payload.email || ''),
        name: String(payload.name || ''),
        role: payload.role === 'admin' || payload.role === 'viewer' ? payload.role : 'user',
        profileId: String(payload.profileId || ''),
        jti: payload.jti,
        iat: payload.iat,
        exp: payload.exp,
      };
    } catch {
      return null;
    }
  }

  static hashRefreshSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
  }

  static verifyRefreshSecret(secret: string, expectedHashHex: string): boolean {
    if (!secret || !expectedHashHex) return false;
    const actualHex = JwtService.hashRefreshSecret(secret);
    const actualBuf = Buffer.from(actualHex, 'utf8');
    const expectedBuf = Buffer.from(expectedHashHex, 'utf8');
    if (actualBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(actualBuf, expectedBuf);
  }

  static generateRefreshTokenRecord(
    userId: string,
    userAgent?: string,
    ip?: string,
    existingFamilyId?: string
  ): { token: string; record: RefreshTokenRecord } {
    const tokenId = randomBytes(16).toString('hex');
    const tokenSecret = randomBytes(32).toString('hex');
    const token = `rt_${tokenId}_${tokenSecret}`;
    const now = Date.now();

    const record: RefreshTokenRecord = {
      tokenId,
      tokenSecretHash: JwtService.hashRefreshSecret(tokenSecret),
      userId,
      familyId: existingFamilyId || randomUUID(),
      expiresAt: now + REFRESH_TOKEN_EXPIRY_SECONDS * 1000,
      createdAt: now,
      userAgent,
      ip,
      isRevoked: false,
    };

    return { token, record };
  }

  static parseRefreshToken(refreshTokenString: string): { tokenId: string; tokenSecret: string } | null {
    if (typeof refreshTokenString !== 'string') return null;
    const match = /^rt_([a-f0-9]{32})_([a-f0-9]{64})$/.exec(refreshTokenString.trim());
    if (!match) return null;
    return {
      tokenId: match[1],
      tokenSecret: match[2],
    };
  }

  static extractTokenId(refreshTokenString: string): string | null {
    return JwtService.parseRefreshToken(refreshTokenString)?.tokenId ?? null;
  }
}
