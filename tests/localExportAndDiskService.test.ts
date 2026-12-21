import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as XLSX from 'xlsx';
import 'fake-indexeddb/auto';
import { LocalExportService, PortfolioExportDataset } from '../src/lib/services/localExportService';
import { LocalDiskStorageService, LocalDirectoryHandle } from '../src/lib/services/localDiskStorageService';

const sampleDataset: PortfolioExportDataset = {
  accounts: [
    {
      id: 'xtb-1',
      brokerId: 'XTB',
      accountNumber: '1726393',
      name: 'XTB CZK, Hlavní',
      baseCurrency: 'CZK',
      cashBalances: { CZK: 15000, EUR: 200, USD: 0, GBP: 0 },
      lastImportAt: '2026-12-08T09:00:00Z',
    },
  ],
  holdings: [
    {
      id: 'xtb-1:AAPL',
      accountId: 'xtb-1',
      brokerId: 'XTB',
      rawTicker: 'AAPL.US',
      normalizedTicker: 'AAPL',
      name: 'Apple "Inc."',
      isin: 'US0378331005',
      assetClass: 'EQUITY',
      instrumentCurrency: 'USD',
      totalQuantity: 10,
      averageOpenPrice: 150,
      currentPrice: 200,
      lastPriceUpdate: '2026-12-08T09:00:00Z',
      tags: ['US Tech', 'Mega Cap'],
    },
  ],
  lots: [
    {
      id: 'lot-1',
      accountId: 'xtb-1',
      holdingId: 'xtb-1:AAPL',
      ticketId: 'T1',
      type: 'BUY',
      quantity: 10,
      openPrice: 150,
      openDateUtc: '2024-01-10T10:00:00Z',
      instrumentCurrency: 'USD',
    },
  ],
  closedPositions: [
    {
      id: 'cp-1',
      accountId: 'xtb-1',
      brokerId: 'XTB',
      rawTicker: 'MSFT.US',
      normalizedTicker: 'MSFT',
      name: 'Microsoft',
      assetClass: 'EQUITY',
      instrumentCurrency: 'USD',
      volume: 5,
      openPrice: 300,
      openDateUtc: '2022-01-01T10:00:00Z',
      closePrice: 400,
      closeDateUtc: '2025-06-01T10:00:00Z',
      holdingPeriodDays: 1247,
      purchaseValueNative: 1500,
      saleValueNative: 2000,
      profitNative: 500,
      profitPercent: 33.33,
      commissionNative: 0,
      purchaseValueTarget: 33000,
      saleValueTarget: 44000,
      profitTarget: 11000,
      commissionTarget: 0,
      isTimeTestExempt: true,
      estimatedTaxSavedTarget: 1650,
    },
  ],
  dividends: [
    {
      id: 'div-1',
      profileId: 'p1',
      accountId: 'xtb-1',
      brokerId: 'XTB',
      rawTicker: 'AAPL.US',
      normalizedTicker: 'AAPL',
      paymentDateUtc: '2026-05-15T00:00:00Z',
      yearMonth: '2026-05',
      grossAmount: 10,
      withholdingTax: 1.5,
      netAmount: 8.5,
      currency: 'USD',
      fxRateToCZK: 22,
      grossAmountCZK: 220,
      withholdingTaxCZK: 33,
      netAmountCZK: 187,
    },
  ],
  cashLedger: [
    {
      id: 'cash-1',
      accountId: 'xtb-1',
      type: 'DEPOSIT',
      amount: 50000,
      currency: 'CZK',
      timeUtc: '2024-01-01T08:00:00Z',
      comment: 'Initial deposit',
    },
  ],
};

describe('LocalExportService & LocalDiskStorageService', () => {
  const origWindow = globalThis.window;

  beforeEach(async () => {
    await LocalDiskStorageService.clearDirectory();
  });

  afterEach(() => {
    globalThis.window = origWindow;
  });

  it('builds unified CSV files with UTF-8 BOM and RFC 4180 escaping', () => {
    const files = LocalExportService.buildAllCsvFiles(sampleDataset);

    expect(Object.keys(files).sort()).toEqual([
      'accounts.csv',
      'cash_ledger.csv',
      'closed_positions.csv',
      'dividends.csv',
      'holdings.csv',
      'lots.csv',
    ]);

    expect(files['holdings.csv'].startsWith('\uFEFF')).toBe(true);
    expect(files['holdings.csv']).toContain('"Apple ""Inc."""');
    expect(files['holdings.csv']).toContain('US Tech; Mega Cap');
    expect(files['accounts.csv']).toContain('"XTB CZK, Hlavní"');
    expect(files['closed_positions.csv']).toContain('YES');

    const formulaDataset: PortfolioExportDataset = {
      ...sampleDataset,
      holdings: [
        {
          ...sampleDataset.holdings[0],
          name: '=CMD|\' /C calc\'!A0',
          tags: ['+SUM(1,1)', '-2+3', '@HYPERLINK("http://x")'],
        },
      ],
    };
    const formulaCsv = LocalExportService.buildAllCsvFiles(formulaDataset)['holdings.csv'];
    expect(formulaCsv).toContain("'=CMD|' /C calc'!A0");
    expect(formulaCsv).toContain("'+SUM(1,1); -2+3; @HYPERLINK");
  });

  it('builds a valid multi-sheet Excel (.xlsx) workbook', () => {
    const buffer = LocalExportService.buildExcelWorkbookBuffer(sampleDataset);
    const wb = XLSX.read(buffer, { type: 'array' });

    expect(wb.SheetNames).toEqual([
      'Holdings',
      'Lots',
      'Closed Positions',
      'Dividends',
      'Cash Ledger',
      'Accounts',
    ]);

    const holdingsRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Holdings']);
    expect(holdingsRows).toHaveLength(1);
    expect(holdingsRows[0].Ticker).toBe('AAPL');
    expect(holdingsRows[0].MarketValueNative).toBe(2000);
  });

  it('persists unified CSVs and snapshot into a chosen local directory handle', async () => {
    const writtenFiles = new Map<string, string>();
    const fakeHandle: LocalDirectoryHandle = {
      name: 'MyPortfolioBackup',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFileHandle: async (name: string) => ({
        createWritable: async () => {
          let content = '';
          return {
            write: async (data: string) => {
              content += data;
            },
            close: async () => {
              writtenFiles.set(name, content);
            },
          };
        },
      }),
    };

    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      showDirectoryPicker: async () => fakeHandle,
    };

    expect(LocalDiskStorageService.isSupported()).toBe(true);

    const status = await LocalDiskStorageService.pickDirectory();
    expect(status?.name).toBe('MyPortfolioBackup');

    const result = await LocalDiskStorageService.writeDatasetToDirectory(sampleDataset);
    expect(result.directoryName).toBe('MyPortfolioBackup');
    expect(result.filesWritten).toHaveLength(7);
    expect(writtenFiles.has('holdings.csv')).toBe(true);
    expect(writtenFiles.has('portfolio_snapshot.json')).toBe(true);

    const snapshot = JSON.parse(writtenFiles.get('portfolio_snapshot.json') || '{}');
    expect(snapshot.counts.holdings).toBe(1);
    expect(snapshot.counts.dividends).toBe(1);
  });
});
