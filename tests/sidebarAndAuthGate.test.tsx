// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App, resetAppBootstrapForTests } from '../src/App';
import { db, setDbAuthWriteAllowed, clearAllTablesForSessionReset } from '../src/lib/db';
import { useAuthStore } from '../src/lib/stores/useAuthStore';
import { usePortfolioStore } from '../src/lib/stores/usePortfolioStore';
import { useBudgetStore } from '../src/lib/stores/useBudgetStore';
import { usePreferencesStore } from '../src/lib/stores/usePreferencesStore';
import { ServerSyncService } from '../src/lib/services/serverSyncService';

async function resetUiTestState() {
  resetAppBootstrapForTests();
  ServerSyncService.resetForTests();
  setDbAuthWriteAllowed(false);
  await clearAllTablesForSessionReset();
  usePortfolioStore.getState().resetStore();
  useBudgetStore.getState().resetStore();
  usePreferencesStore.setState({
    privacyMode: false,
    activeTab: 'dashboard',
    sidebarCollapsed: false,
  });
  useAuthStore.setState({
    user: null,
    accessToken: null,
    isAuthenticated: false,
    isAuthInitialized: false,
    isSubmitting: false,
    storageStatus: null,
    sampleFilesAvailable: false,
    authSessionEpoch: 0,
    syncStatus: 'idle',
    lastSyncError: null,
    syncBlocked: false,
    error: null,
  });
  localStorage.clear();
}

describe('AuthGate & Collapsible Left Sidebar UI', () => {
  beforeEach(async () => {
    await db.open();
    await resetUiTestState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders full-page AuthPage when unauthenticated and never calls /api/sync or /api/auth/status', async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('navigation', { name: 'Hlavní navigace' })).not.toBeInTheDocument();
    expect(calledUrls).not.toContain('/api/sync');
    expect(calledUrls).not.toContain('/api/auth/status');

    // Failed login keeps form mounted with error alert
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), 'bad@example.com');
    await user.type(screen.getByLabelText('Heslo'), 'wrongpass');
    await user.click(screen.getByRole('button', { name: 'Přihlásit se' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeInTheDocument();
  });

  it('renders all 8 tabs in compactable left Sidebar, supports empty-state budget tab, and wipes on logout', async () => {
    const testUser = {
      id: 'ui-user-1',
      email: 'ui@example.com',
      name: 'UI Tester',
      role: 'user',
      profileId: 'prof_ui_1',
      createdAt: '2026-01-01T00:00:00Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/auth/me') {
        return new Response(JSON.stringify({ user: testUser }), { status: 200 });
      }
      if (url === '/api/auth/status') {
        return new Response(
          JSON.stringify({
            storage: { type: 'upstash', connected: true, namespace: 'pt:' },
            entityBreakdown: {},
            portfolioKeysCount: 0,
            sampleFilesAvailable: false,
          }),
          { status: 200 }
        );
      }
      if (url === '/api/sync' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ success: true, hasData: false, data: {} }), {
          status: 200,
        });
      }
      if (url === '/api/sync' && init?.method === 'POST') {
        return new Response(JSON.stringify({ success: true, syncedAt: '2026-12-05T10:00:00Z' }), {
          status: 200,
        });
      }
      if (url === '/api/fx') {
        return new Response(
          JSON.stringify({ base: 'EUR', rates: { EUR: 1, CZK: 25, USD: 1.1, GBP: 0.85 } }),
          { status: 200 }
        );
      }
      if (url === '/api/auth/logout') {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByLabelText('Hlavní navigace')).toBeInTheDocument();
    });

    // All 8 tabs are present in the left sidebar
    const expectedTabs = [
      'Přehled & Denní změny',
      'Pozice a akcie',
      'Rozpočet & Mzda',
      'Dividendy',
      'Predikce bohatství',
      'Daně & Optimalizace',
      'Vizuální rozpad',
      'Klastry & Pravidla',
    ];
    for (const label of expectedTabs) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }

    // Shows UPSTASH Redis badge in sidebar footer
    expect(screen.getByText('UPSTASH')).toBeInTheDocument();

    const user = userEvent.setup();

    // Clicking 'Rozpočet & Mzda' with 0 holdings opens BudgetPlanner instead of empty state
    await user.click(screen.getByRole('button', { name: 'Rozpočet & Mzda' }));
    await waitFor(() => {
      expect(screen.getByText('Čistá mzda z práce')).toBeInTheDocument();
    });

    // Toggle sidebar compact mode and verify persistence in usePreferencesStore
    const collapseBtn = screen.getByRole('button', { name: 'Zkompaktovat panel' });
    await user.click(collapseBtn);
    expect(usePreferencesStore.getState().sidebarCollapsed).toBe(true);
    expect(screen.getByRole('button', { name: 'Rozbalit panel' })).toBeInTheDocument();

    // Typing 'p' inside an input must NOT toggle privacy mode
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    await user.keyboard('p');
    expect(usePreferencesStore.getState().privacyMode).toBe(false);
    input.remove();

    // Logout returns cleanly to AuthPage
    await user.click(screen.getByRole('button', { name: 'Odhlásit se' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeInTheDocument();
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});
