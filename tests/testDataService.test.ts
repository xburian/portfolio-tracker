import { describe, it, expect } from 'vitest';
import { TestDataService } from '../src/lib/services/testDataService';

describe('TestDataService', () => {
  it('generates a complete, consistent multi-broker test portfolio for a profile', () => {
    const profileId = 'profile_test_1';
    const data = TestDataService.generateTestPortfolio(profileId);

    expect(data.accounts.length).toBeGreaterThanOrEqual(2);
    expect(data.holdings.length).toBeGreaterThanOrEqual(5);
    expect(data.lots.length).toBeGreaterThanOrEqual(data.holdings.length);
    expect(data.closedPositions.length).toBeGreaterThanOrEqual(2);
    expect(data.dividends.length).toBeGreaterThanOrEqual(2);
    expect(data.cashLedger.length).toBeGreaterThanOrEqual(2);
    expect(data.clusters.length).toBeGreaterThanOrEqual(2);

    const accountIds = new Set(data.accounts.map((a) => a.id));
    const holdingIds = new Set(data.holdings.map((h) => h.id));

    for (const h of data.holdings) {
      expect(h.profileId).toBe(profileId);
      expect(accountIds.has(h.accountId)).toBe(true);
    }

    for (const lot of data.lots) {
      expect(lot.profileId).toBe(profileId);
      expect(holdingIds.has(lot.holdingId)).toBe(true);
    }
  });
});
