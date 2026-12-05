import { describe, it, expect, beforeEach } from 'vitest';
import { DividendService } from '../src/lib/services/dividendService';
import { CurrencyService } from '../src/lib/services/currencyService';
import { FireService } from '../src/lib/services/fireService';
import { TaxTimeTestService } from '../src/lib/services/taxTimeTestService';
import { DcaRebalanceService } from '../src/lib/services/dcaRebalanceService';
import { Account, Holding, PositionLot, ValuationDetail } from '../src/types/portfolio';
import { DividendTransaction } from '../src/types/dividend';

describe('Whole-App Revalidation Regression Fixes', () => {
  beforeEach(() => {
    CurrencyService.resetForTests();
  });

  it('calculates DividendService Yield on Cost using trailing holdingId ticker and CZK cost basis', () => {
    CurrencyService.hydrateRates({ EUR: 1.0, CZK: 25.0, USD: 1.0, GBP: 0.85 });

    const holdingId = 'profile_user1:xtb-12345:AAPL';
    const lots: PositionLot[] = [
      {
        id: 'lot-1',
        profileId: 'profile_user1',
        accountId: 'profile_user1:xtb-12345',
        holdingId,
        ticketId: 'T1',
        type: 'BUY',
        quantity: 10,
        openPrice: 100, // 1000 EUR = 25,000 CZK
        openDateUtc: '2024-01-01T00:00:00Z',
        instrumentCurrency: 'EUR',
      },
    ];
    const holdings: Holding[] = [
      {
        id: holdingId,
        profileId: 'profile_user1',
        accountId: 'profile_user1:xtb-12345',
        brokerId: 'XTB',
        rawTicker: 'AAPL.US',
        normalizedTicker: 'AAPL',
        name: 'Apple Inc.',
        assetClass: 'EQUITY',
        instrumentCurrency: 'EUR',
        totalQuantity: 10,
        averageOpenPrice: 100,
        currentPrice: 150,
        lastPriceUpdate: '2026-01-01T00:00:00Z',
        tags: [],
      },
    ];
    const dividends: DividendTransaction[] = [
      {
        id: 'div-1',
        profileId: 'profile_user1',
        accountId: 'profile_user1:xtb-12345',
        brokerId: 'XTB',
        rawTicker: 'AAPL.US',
        normalizedTicker: 'AAPL',
        paymentDateUtc: '2026-01-15T00:00:00Z',
        yearMonth: '2026-01',
        grossAmount: 40,
        withholdingTax: 0,
        netAmount: 40,
        currency: 'EUR',
        fxRateToCZK: 25,
        grossAmountCZK: 1000,
        withholdingTaxCZK: 0,
        netAmountCZK: 1000,
      },
    ];

    const summary = DividendService.aggregateByHolding(dividends, holdings, lots);
    expect(summary).toHaveLength(1);
    // 1,000 CZK net dividend / 25,000 CZK cost = 4.0% YoC
    expect(summary[0].yieldOnCost).toBeCloseTo(4.0, 2);
  });

  it('keeps FIRE calculation currency-consistent when converting CZK portfolio inputs', () => {
    const fireCZK = FireService.calculateComprehensiveFIRE({
      currentPortfolioValue: 2_500_000,
      monthlyDCA: 25_000,
      annualNominalReturn: 0.08,
      swrAnnualRatePct: 3.5,
      essentialMonthlyExpenses: 30_000,
      totalMonthlyExpenses: 50_000,
      liquidCashAndSavings: 200_000,
    });
    expect(fireCZK.tiers.standard.progressPercentage).toBeGreaterThan(10);
  });

  it('scopes TaxTimeTestService.calculateGroupedSummary strictly to filtered account valuations', () => {
    const accounts: Account[] = [
      {
        id: 'p1:xtb-1',
        profileId: 'p1',
        brokerId: 'XTB',
        accountNumber: '1',
        name: 'XTB EUR',
        baseCurrency: 'EUR',
        cashBalances: { CZK: 0, EUR: 0, USD: 0, GBP: 0 },
        lastImportAt: '2026-01-01T00:00:00Z',
      },
    ];

    const acc1Holding: Holding = {
      id: 'p1:xtb-1:SXR8.DE',
      profileId: 'p1',
      accountId: 'p1:xtb-1',
      brokerId: 'XTB',
      rawTicker: 'SXR8.DE',
      normalizedTicker: 'SXR8.DE',
      name: 'iShares Core S&P 500',
      assetClass: 'ETF',
      instrumentCurrency: 'EUR',
      totalQuantity: 10,
      averageOpenPrice: 400,
      currentPrice: 500,
      lastPriceUpdate: '2026-01-01T00:00:00Z',
      tags: [],
    };

    const filteredValuations: ValuationDetail[] = [
      {
        holding: acc1Holding,
        quantity: 10,
        instrumentCurrency: 'EUR',
        currentPriceNative: 500,
        costBasisNative: 4000,
        marketValueNative: 5000,
        unrealizedProfitNative: 1000,
        unrealizedProfitPercent: 25,
        targetCurrency: 'CZK',
        exchangeRateNativeToTarget: 25,
        currentPriceTarget: 12500,
        costBasisTarget: 100000,
        marketValueTarget: 125000,
        unrealizedProfitTarget: 25000,
        pureAssetGainTarget: 25000,
        fxGainTarget: 0,
        weightInPortfolio: 100,
      },
    ];

    const allLots: PositionLot[] = [
      {
        id: 'l-acc1',
        accountId: 'p1:xtb-1',
        holdingId: 'p1:xtb-1:SXR8.DE',
        ticketId: '1',
        type: 'BUY',
        quantity: 10,
        openPrice: 400,
        openDateUtc: '2020-01-01T00:00:00Z',
        instrumentCurrency: 'EUR',
      },
      {
        id: 'l-acc2-other',
        accountId: 'p1:degiro-2',
        holdingId: 'p1:degiro-2:SXR8.DE',
        ticketId: '2',
        type: 'BUY',
        quantity: 99,
        openPrice: 400,
        openDateUtc: '2025-12-01T00:00:00Z',
        instrumentCurrency: 'EUR',
      },
    ];

    const grouped = TaxTimeTestService.calculateGroupedSummary(
      filteredValuations,
      allLots,
      accounts,
      'CZK',
      new Date('2026-06-01T00:00:00Z')
    );

    expect(grouped.holdings).toHaveLength(1);
    expect(grouped.holdings[0].totalQuantity).toBe(10);
    expect(grouped.holdings[0].exemptQuantity).toBe(10);
  });

  it('never produces negative DCA allocations after rounding adjustment', () => {
    const plan = DcaRebalanceService.calculateDCARebalance(
      [],
      [
        {
          id: 't1',
          targetType: 'CLUSTER',
          targetId: 'cluster_sp500',
          name: 'S&P 500',
          targetWeightPercent: 100,
          currentWeightPercent: 0,
          currentValueCZK: 0,
          driftPercent: -100,
          allocatedDepositCZK: 0,
          postDepositValueCZK: 0,
          postDepositWeightPercent: 0,
          postDepositDriftPercent: 0,
          isUnderweight: true,
        },
      ],
      1000
    );
    for (const item of plan.targetAllocations) {
      expect(item.allocatedDepositCZK).toBeGreaterThanOrEqual(0);
    }
  });
});
