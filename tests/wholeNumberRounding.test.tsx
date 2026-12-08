// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { MoneyDisplay } from '../src/components/common/MoneyDisplay';
import { usePreferencesStore } from '../src/lib/stores/usePreferencesStore';
import { useCurrencyStore } from '../src/lib/stores/useCurrencyStore';
import { CurrencyService } from '../src/lib/services/currencyService';

describe('Whole-number rounding preference', () => {
  beforeEach(() => {
    CurrencyService.resetForTests();
    CurrencyService.hydrateRates({ EUR: 1.0, CZK: 25.0, USD: 1.25, GBP: 0.85 });
    usePreferencesStore.setState({ roundWholeNumbers: true, privacyMode: false });
  });

  it('rounds MoneyDisplay to whole numbers when roundWholeNumbers is true', () => {
    const { container } = render(<MoneyDisplay amount={1234.67} currency="USD" />);
    expect(container.textContent).toContain('$1,235');
    expect(container.textContent).not.toContain('.67');
  });

  it('shows 2 decimals in MoneyDisplay when roundWholeNumbers is false', () => {
    usePreferencesStore.setState({ roundWholeNumbers: false });
    const { container } = render(<MoneyDisplay amount={1234.67} currency="USD" />);
    expect(container.textContent).toContain('$1,234.67');
  });

  it('rounds formatCurrency output to whole numbers when enabled', () => {
    // 1000 CZK / 20 = 50 USD; 1010 CZK / 20 = 50.5 USD -> $51
    const formattedRounded = useCurrencyStore.getState().formatCurrency(1010, 'USD');
    expect(formattedRounded).toBe('$51');

    usePreferencesStore.setState({ roundWholeNumbers: false });
    const formattedExact = useCurrencyStore.getState().formatCurrency(1010, 'USD');
    expect(formattedExact).toBe('$50.50');
  });
});
