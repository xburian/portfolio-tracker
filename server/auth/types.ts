export type UserRole = 'admin' | 'user' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: UserRole;
  profileId: string;
  createdAt: string;
  lastLoginAt?: string;
}

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  profileId: string;
  createdAt: string;
  lastLoginAt?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export interface RefreshTokenRecord {
  tokenId: string;
  tokenSecretHash: string;
  userId: string;
  familyId: string;
  expiresAt: number; // epoch ms
  createdAt: number;
  userAgent?: string;
  ip?: string;
  isRevoked: boolean;
}

export interface JwtAccessPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  profileId: string;
  jti: string;
  iat?: number;
  exp?: number;
}

export interface RegisterDto {
  email: string;
  password: string;
  name?: string;
}

export interface LoginDto {
  email: string;
  password: string;
}

export type ApiKeyScope = 'read' | 'write' | 'analyze';

export interface ApiKeyRecord {
  keyId: string;
  userId: string;
  name: string;
  prefix: string;
  tokenHash: string;
  scopes: ApiKeyScope[];
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
}

export interface ApiKeyPublic {
  keyId: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
}

export interface AuthContext extends JwtAccessPayload {
  authType: 'jwt' | 'pat';
  scopes?: ApiKeyScope[];
  keyId?: string;
}
