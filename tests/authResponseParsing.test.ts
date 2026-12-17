// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db, clearAllTablesForSessionReset, isDbAuthWriteAllowed, setDbAuthWriteAllowed } from '../src/lib/db';
import {
  useAuthStore,
  parseAuthJsonResponse,
  resolveAuthErrorMessage,
} from '../src/lib/stores/useAuthStore';

const sampleUser = {
  id: 'usr_test_1',
  email: 'lukas@example.com',
  name: 'Lukas',
  role: 'user' as const,
  profileId: 'prof_1',
  createdAt: '2026-12-01T00:00:00.000Z',
};

async function resetAuthState() {
  setDbAuthWriteAllowed(false);
  await clearAllTablesForSessionReset();
  useAuthStore.setState({
    user: null,
    accessToken: null,
    isAuthenticated: false,
    isAuthInitialized: true,
    isSubmitting: false,
    storageStatus: null,
    sampleFilesAvailable: false,
    demoLoginAvailable: false,
    authSessionEpoch: 1,
    syncStatus: 'idle',
    lastSyncError: null,
    syncBlocked: false,
    error: null,
  });
}

describe('Auth response JSON parsing & error hardening', () => {
  beforeEach(async () => {
    await db.open();
    await resetAuthState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseAuthJsonResponse', () => {
    it('parses a valid JSON object body', async () => {
      const res = new Response(JSON.stringify({ ok: true, user: sampleUser }), { status: 200 });
      await expect(parseAuthJsonResponse(res)).resolves.toEqual({ ok: true, user: sampleUser });
    });

    it('returns null for empty, plain-text, or HTML server error responses without throwing', async () => {
      await expect(parseAuthJsonResponse(new Response('', { status: 500 }))).resolves.toBeNull();
      await expect(
        parseAuthJsonResponse(new Response('A server error occurred', { status: 500 }))
      ).resolves.toBeNull();
      await expect(
        parseAuthJsonResponse(new Response('<!doctype html><html>500</html>', { status: 500 }))
      ).resolves.toBeNull();
    });

    it('returns null for valid non-object JSON values (null, arrays, primitives)', async () => {
      await expect(parseAuthJsonResponse(new Response('null', { status: 200 }))).resolves.toBeNull();
      await expect(parseAuthJsonResponse(new Response('[1,2,3]', { status: 200 }))).resolves.toBeNull();
      await expect(parseAuthJsonResponse(new Response('"hello"', { status: 200 }))).resolves.toBeNull();
      await expect(parseAuthJsonResponse(new Response('123', { status: 200 }))).resolves.toBeNull();
      await expect(parseAuthJsonResponse(new Response('true', { status: 200 }))).resolves.toBeNull();
    });
  });

  describe('resolveAuthErrorMessage', () => {
    it('returns trimmed-nonempty data.error when present', () => {
      const res = new Response('', { status: 401 });
      expect(resolveAuthErrorMessage(res, { error: 'Neplatné heslo' }, 'Fallback')).toBe(
        'Neplatné heslo'
      );
    });

    it('ignores blank or non-string data.error and falls back properly', () => {
      const res401 = new Response('', { status: 401 });
      expect(resolveAuthErrorMessage(res401, { error: '   ' }, 'Fallback 401')).toBe('Fallback 401');
      expect(resolveAuthErrorMessage(res401, { error: 42 }, 'Fallback 401')).toBe('Fallback 401');
    });

    it('returns HTTP 5xx server error message when status >= 500 and body lacks error', () => {
      expect(resolveAuthErrorMessage(new Response('', { status: 500 }), null, 'Fallback')).toBe(
        'Chyba serveru (HTTP 500). Zkuste to prosím znovu později.'
      );
      expect(resolveAuthErrorMessage(new Response('', { status: 502 }), null, 'Fallback')).toBe(
        'Chyba serveru (HTTP 502). Zkuste to prosím znovu později.'
      );
      expect(resolveAuthErrorMessage(new Response('', { status: 499 }), null, 'Fallback')).toBe(
        'Fallback'
      );
    });
  });

  describe('useAuthStore login / register / loginAsDemo / refreshTokens', () => {
    it('handles HTTP 500 non-JSON crash on login without exposing SyntaxError ("The string did not match the expected pattern.")', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('FUNCTION_INVOCATION_FAILED: Internal Server Error', {
          status: 500,
          headers: { 'Content-Type': 'text/plain' },
        })
      );

      const ok = await useAuthStore.getState().login('lukas@example.com', 'secret123');
      const state = useAuthStore.getState();

      expect(ok).toBe(false);
      expect(state.isAuthenticated).toBe(false);
      expect(state.isSubmitting).toBe(false);
      expect(state.error).toBe('Chyba serveru (HTTP 500). Zkuste to prosím znovu později.');
    });

    it('handles 401 JSON error and 400 non-JSON error on login', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Špatné heslo' }), { status: 401 }))
        .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }));

      expect(await useAuthStore.getState().login('a@b.cz', 'x')).toBe(false);
      expect(useAuthStore.getState().error).toBe('Špatné heslo');

      expect(await useAuthStore.getState().login('a@b.cz', 'x')).toBe(false);
      expect(useAuthStore.getState().error).toBe('Přihlášení se nezdařilo');
    });

    it('rejects 200 login response missing user or accessToken', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('<html>OK</html>', { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ user: sampleUser }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 }));

      for (let i = 0; i < 3; i++) {
        const ok = await useAuthStore.getState().login('lukas@example.com', 'secret123');
        const state = useAuthStore.getState();
        expect(ok).toBe(false);
        expect(state.isAuthenticated).toBe(false);
        expect(state.isSubmitting).toBe(false);
        expect(state.error).toBe('Server vrátil neplatnou odpověď.');
      }
    });

    it('handles 500 non-JSON, 400 non-JSON, and valid 201 JSON on register', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('Server crashed', { status: 503 }))
        .mockResolvedValueOnce(new Response('Bad request', { status: 400 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ user: sampleUser, accessToken: 'tok_reg' }), { status: 201 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ storage: { type: 'memory', connected: true } }), { status: 200 })
        );

      expect(await useAuthStore.getState().register('lukas@example.com', 'secret123', 'Lukas')).toBe(
        false
      );
      expect(useAuthStore.getState().error).toBe(
        'Chyba serveru (HTTP 503). Zkuste to prosím znovu později.'
      );
      expect(useAuthStore.getState().isSubmitting).toBe(false);

      expect(await useAuthStore.getState().register('lukas@example.com', 'secret123', 'Lukas')).toBe(
        false
      );
      expect(useAuthStore.getState().error).toBe('Registrace se nezdařila');

      expect(await useAuthStore.getState().register('lukas@example.com', 'secret123', 'Lukas')).toBe(
        true
      );
      const regState = useAuthStore.getState();
      expect(regState.isAuthenticated).toBe(true);
      expect(regState.isAuthInitialized).toBe(true);
      expect(regState.isSubmitting).toBe(false);
      expect(regState.syncBlocked).toBe(false);
      expect(regState.syncStatus).toBe('idle');
      expect(regState.authSessionEpoch).toBe(2);
      expect(regState.accessToken).toBe('tok_reg');
      expect(regState.error).toBeNull();
      expect(isDbAuthWriteAllowed()).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    });

    it('handles 500 non-JSON, 403 non-JSON, and 200 incomplete payload on loginAsDemo', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('<html>500</html>', { status: 500 }))
        .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ user: sampleUser }), { status: 200 }));

      expect(await useAuthStore.getState().loginAsDemo()).toBe(false);
      expect(useAuthStore.getState().error).toBe(
        'Chyba serveru (HTTP 500). Zkuste to prosím znovu později.'
      );

      expect(await useAuthStore.getState().loginAsDemo()).toBe(false);
      expect(useAuthStore.getState().error).toBe('Demo přihlášení se nezdařilo');

      expect(await useAuthStore.getState().loginAsDemo()).toBe(false);
      expect(useAuthStore.getState().error).toBe('Server vrátil neplatnou odpověď.');
    });

    it('handles non-JSON / incomplete 200 and valid 200 responses on refreshTokens', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('<html>500</html>', { status: 500 }))
        .mockResolvedValueOnce(new Response('<html>200</html>', { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ user: sampleUser }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ user: sampleUser, accessToken: 'tok_refreshed' }), {
            status: 200,
          })
        );

      expect(await useAuthStore.getState().refreshTokens()).toBe(false);
      expect(await useAuthStore.getState().refreshTokens()).toBe(false);
      expect(await useAuthStore.getState().refreshTokens()).toBe(false);
      expect(useAuthStore.getState().isAuthenticated).toBe(false);

      expect(await useAuthStore.getState().refreshTokens()).toBe(true);
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().isAuthInitialized).toBe(true);
      expect(useAuthStore.getState().accessToken).toBe('tok_refreshed');
      expect(useAuthStore.getState().user).toEqual(sampleUser);
      expect(isDbAuthWriteAllowed()).toBe(true);
    });

    it('handles network rejection errors cleanly across login, register, and loginAsDemo', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(new Error('Network down'))
        .mockRejectedValueOnce(new Error())
        .mockRejectedValueOnce('timeout');

      expect(await useAuthStore.getState().login('lukas@example.com', 'secret123')).toBe(false);
      expect(useAuthStore.getState().error).toBe('Network down');
      expect(useAuthStore.getState().isSubmitting).toBe(false);

      expect(await useAuthStore.getState().register('lukas@example.com', 'secret123')).toBe(false);
      expect(useAuthStore.getState().error).toBe('Chyba připojení k serveru');
      expect(useAuthStore.getState().isSubmitting).toBe(false);

      expect(await useAuthStore.getState().loginAsDemo()).toBe(false);
      expect(useAuthStore.getState().error).toBe('Chyba připojení k serveru');
      expect(useAuthStore.getState().isSubmitting).toBe(false);
    });
  });
});
