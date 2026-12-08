import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryStorage } from '../server/storage/memoryStorage';
import { handleApiRequest } from '../server/app';
import { ApiKeyService } from '../server/auth/apiKeyService';

describe('Personal Access Token (API Key) Authentication', () => {
  let storage: MemoryStorage;
  let jwtToken: string;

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
          email: 'pat-tester@example.com',
          password: 'StrongPassword123!',
          name: 'PAT Tester',
        }),
      }),
      { storage }
    );
    const regJson = await regRes.json();
    jwtToken = regJson.accessToken;
  });

  it('creates, lists, verifies, and revokes a PAT via /api/auth/api-keys', async () => {
    // 1. Create PAT
    const createRes = await handleApiRequest(
      new Request('http://localhost:3001/api/auth/api-keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${jwtToken}`,
        },
        body: JSON.stringify({
          name: 'Claude MCP',
          scopes: ['read', 'write'],
        }),
      }),
      { storage }
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.token).toMatch(/^pt_pat_[a-f0-9]{8}_/);
    expect(created.key.name).toBe('Claude MCP');

    // 2. List PATs (token secret must NOT be returned)
    const listRes = await handleApiRequest(
      new Request('http://localhost:3001/api/auth/api-keys', {
        method: 'GET',
        headers: { Authorization: `Bearer ${jwtToken}` },
      }),
      { storage }
    );
    expect(listRes.status).toBe(200);
    const listed = await listRes.json();
    expect(listed.keys).toHaveLength(1);
    expect(listed.keys[0].keyId).toBe(created.key.keyId);
    expect(listed.keys[0].tokenHash).toBeUndefined();

    // 3. PAT cannot manage other PATs (requires JWT)
    const patManageRes = await handleApiRequest(
      new Request('http://localhost:3001/api/auth/api-keys', {
        method: 'GET',
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      { storage }
    );
    expect(patManageRes.status).toBe(403);

    // 4. PAT can access /api/v1/portfolio
    const v1Res = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/portfolio', {
        method: 'GET',
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      { storage }
    );
    expect(v1Res.status).toBe(200);

    // 5. Revoke PAT and verify immediate rejection
    const delRes = await handleApiRequest(
      new Request(`http://localhost:3001/api/auth/api-keys/${created.key.keyId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${jwtToken}` },
      }),
      { storage }
    );
    expect(delRes.status).toBe(200);

    const afterRevokeRes = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/portfolio', {
        method: 'GET',
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      { storage }
    );
    expect(afterRevokeRes.status).toBe(401);
  });

  it('enforces read vs write scopes on v1 endpoints', async () => {
    const svc = new ApiKeyService(storage);
    const { token: readOnlyToken } = await svc.createKey('user_1', {
      name: 'Read Only',
      scopes: ['read'],
    });

    const writeAttempt = await handleApiRequest(
      new Request('http://localhost:3001/api/v1/recommendations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readOnlyToken}`,
        },
        body: JSON.stringify({
          action: 'BUY_MORE',
          title: 'Should fail',
          rationale: 'Read-only key',
        }),
      }),
      { storage }
    );
    expect(writeAttempt.status).toBe(403);
  });
});
