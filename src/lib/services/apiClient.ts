export interface AuthBridge {
  getAccessToken: () => string | null;
  refreshSession: () => Promise<boolean>;
  onForceLogout: () => Promise<void> | void;
}

let authBridge: AuthBridge | null = null;
let inFlightRefreshPromise: Promise<boolean> | null = null;

export function registerAuthBridge(bridge: AuthBridge): void {
  authBridge = bridge;
}

const AUTH_NO_RETRY_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
]);

function isAuthNoRetryPath(input: string): boolean {
  try {
    const pathname = input.startsWith('http') ? new URL(input).pathname : input.split('?')[0];
    return AUTH_NO_RETRY_PATHS.has(pathname);
  } catch {
    return false;
  }
}

async function runSingleFlightRefresh(): Promise<boolean> {
  if (!authBridge) return false;
  if (inFlightRefreshPromise) return inFlightRefreshPromise;

  const exec = async () => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return await navigator.locks.request('pt-auth-refresh-lock', async () => {
        return await authBridge!.refreshSession();
      });
    }
    return await authBridge!.refreshSession();
  };

  inFlightRefreshPromise = exec().finally(() => {
    inFlightRefreshPromise = null;
  });

  return inFlightRefreshPromise;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = (): Headers => {
    const headers = new Headers(init.headers);
    if (!headers.has('X-Requested-With')) {
      headers.set('X-Requested-With', 'fetch');
    }
    const token = authBridge?.getAccessToken();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return headers;
  };

  const firstRes = await fetch(input, {
    ...init,
    credentials: 'include',
    headers: buildHeaders(),
  });

  if (firstRes.status !== 401 || isAuthNoRetryPath(input) || !authBridge) {
    return firstRes;
  }

  const refreshed = await runSingleFlightRefresh();
  if (!refreshed) {
    await authBridge.onForceLogout();
    return firstRes;
  }

  // Retry once with freshly rotated access token
  const retryHeaders = new Headers(init.headers);
  if (!retryHeaders.has('X-Requested-With')) {
    retryHeaders.set('X-Requested-With', 'fetch');
  }
  const newToken = authBridge.getAccessToken();
  if (newToken) {
    retryHeaders.set('Authorization', `Bearer ${newToken}`);
  }

  return await fetch(input, {
    ...init,
    credentials: 'include',
    headers: retryHeaders,
  });
}
