import * as XLSX from 'xlsx';
import {
  Account,
  CashLedgerTransaction,
  ClosedPosition,
  Holding,
  PositionLot,
} from '@/types/portfolio';
import { DividendTransaction } from '@/types/dividend';

export interface PortfolioExportDataset {
  accounts: Account[];
  holdings: Holding[];
  lots: PositionLot[];
  closedPositions: ClosedPosition[];
  dividends: DividendTransaction[];
  cashLedger: CashLedgerTransaction[];
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const PLAIN_NUMBER_RE = /^-?\d+(\.\d+)?$/;

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (typeof value === 'string' && FORMULA_PREFIX_RE.test(str) && !PLAIN_NUMBER_RE.test(str.trim())) {
    str = `'${str}`;
  }
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function rowsToCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const bodyLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  // UTF-8 BOM so Excel opens Czech diacritics cleanly
  return '\uFEFF' + [headerLine, ...bodyLines].join('\r\n') + '\r\n';
}

export class LocalExportService {
  static buildHoldingsRows(holdings: Holding[]): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'HoldingId',
      'Broker',
      'AccountId',
      'Ticker',
      'RawTicker',
      'Name',
      'ISIN',
      'AssetClass',
      'Currency',
      'Quantity',
      'AverageOpenPrice',
      'CurrentPrice',
      'MarketValueNative',
      'UnrealizedPnLNative',
      'ClusterId',
      'Tags',
      'LastPriceUpdate',
    ];
    const rows = holdings.map((h) => {
      const mv = h.totalQuantity * h.currentPrice;
      const cost = h.totalQuantity * h.averageOpenPrice;
      return [
        h.id,
        h.brokerId,
        h.accountId,
        h.normalizedTicker,
        h.rawTicker,
        h.name,
        h.isin || '',
        h.assetClass,
        h.instrumentCurrency,
        h.totalQuantity,
        h.averageOpenPrice,
        h.currentPrice,
        Number(mv.toFixed(4)),
        Number((mv - cost).toFixed(4)),
        h.clusterId || '',
        (h.tags || []).join('; '),
        h.lastPriceUpdate,
      ];
    });
    return { headers, rows };
  }

  static buildLotsRows(lots: PositionLot[]): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'LotId',
      'HoldingId',
      'AccountId',
      'TicketId',
      'Type',
      'Quantity',
      'OpenPrice',
      'Currency',
      'OpenDateUtc',
    ];
    const rows = lots.map((l) => [
      l.id,
      l.holdingId,
      l.accountId,
      l.ticketId,
      l.type,
      l.quantity,
      l.openPrice,
      l.instrumentCurrency,
      l.openDateUtc,
    ]);
    return { headers, rows };
  }

  static buildClosedPositionsRows(
    closedPositions: ClosedPosition[]
  ): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'Id',
      'Broker',
      'AccountId',
      'Ticker',
      'RawTicker',
      'Name',
      'ISIN',
      'AssetClass',
      'Currency',
      'Volume',
      'OpenPrice',
      'ClosePrice',
      'OpenDateUtc',
      'CloseDateUtc',
      'HoldingPeriodDays',
      'TimeTestExempt',
      'ProfitNative',
      'ProfitPercent',
      'CommissionNative',
      'Comment',
    ];
    const rows = closedPositions.map((c) => [
      c.id,
      c.brokerId,
      c.accountId,
      c.normalizedTicker,
      c.rawTicker,
      c.name,
      c.isin || '',
      c.assetClass,
      c.instrumentCurrency,
      c.volume,
      c.openPrice,
      c.closePrice,
      c.openDateUtc,
      c.closeDateUtc,
      c.holdingPeriodDays,
      c.isTimeTestExempt ? 'YES' : 'NO',
      c.profitNative,
      c.profitPercent,
      c.commissionNative,
      c.comment || '',
    ]);
    return { headers, rows };
  }

  static buildDividendsRows(
    dividends: DividendTransaction[]
  ): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'Id',
      'Broker',
      'AccountId',
      'Ticker',
      'RawTicker',
      'ISIN',
      'PaymentDateUtc',
      'Currency',
      'GrossAmount',
      'WithholdingTax',
      'NetAmount',
      'NetAmountCZK',
      'Comment',
    ];
    const rows = dividends.map((d) => [
      d.id,
      d.brokerId,
      d.accountId,
      d.normalizedTicker,
      d.rawTicker,
      d.isin || '',
      d.paymentDateUtc,
      d.currency,
      d.grossAmount,
      d.withholdingTax,
      d.netAmount,
      d.netAmountCZK,
      d.comment || '',
    ]);
    return { headers, rows };
  }

  static buildCashLedgerRows(
    cashLedger: CashLedgerTransaction[]
  ): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'Id',
      'AccountId',
      'Type',
      'Amount',
      'Currency',
      'TimeUtc',
      'RelatedTicketId',
      'Comment',
    ];
    const rows = cashLedger.map((t) => [
      t.id,
      t.accountId,
      t.type,
      t.amount,
      t.currency,
      t.timeUtc,
      t.relatedTicketId || '',
      t.comment || '',
    ]);
    return { headers, rows };
  }

  static buildAccountsRows(accounts: Account[]): { headers: string[]; rows: unknown[][] } {
    const headers = [
      'AccountId',
      'Broker',
      'AccountNumber',
      'Name',
      'BaseCurrency',
      'CashCZK',
      'CashEUR',
      'CashUSD',
      'CashGBP',
      'LastImportAt',
    ];
    const rows = accounts.map((a) => [
      a.id,
      a.brokerId,
      a.accountNumber,
      a.name,
      a.baseCurrency,
      a.cashBalances?.CZK || 0,
      a.cashBalances?.EUR || 0,
      a.cashBalances?.USD || 0,
      a.cashBalances?.GBP || 0,
      a.lastImportAt,
    ]);
    return { headers, rows };
  }

  /**
   * Builds a map of unified CSV filenames to their UTF-8 CSV contents.
   */
  static buildAllCsvFiles(data: PortfolioExportDataset): Record<string, string> {
    const h = this.buildHoldingsRows(data.holdings);
    const l = this.buildLotsRows(data.lots);
    const c = this.buildClosedPositionsRows(data.closedPositions);
    const d = this.buildDividendsRows(data.dividends);
    const cl = this.buildCashLedgerRows(data.cashLedger);
    const a = this.buildAccountsRows(data.accounts);

    return {
      'holdings.csv': rowsToCsv(h.headers, h.rows),
      'lots.csv': rowsToCsv(l.headers, l.rows),
      'closed_positions.csv': rowsToCsv(c.headers, c.rows),
      'dividends.csv': rowsToCsv(d.headers, d.rows),
      'cash_ledger.csv': rowsToCsv(cl.headers, cl.rows),
      'accounts.csv': rowsToCsv(a.headers, a.rows),
    };
  }

  /**
   * Builds a multi-sheet Excel (.xlsx) workbook buffer containing all unified datasets.
   */
  static buildExcelWorkbookBuffer(data: PortfolioExportDataset): Uint8Array {
    const wb = XLSX.utils.book_new();
    const sheets: Array<{ name: string; table: { headers: string[]; rows: unknown[][] } }> = [
      { name: 'Holdings', table: this.buildHoldingsRows(data.holdings) },
      { name: 'Lots', table: this.buildLotsRows(data.lots) },
      { name: 'Closed Positions', table: this.buildClosedPositionsRows(data.closedPositions) },
      { name: 'Dividends', table: this.buildDividendsRows(data.dividends) },
      { name: 'Cash Ledger', table: this.buildCashLedgerRows(data.cashLedger) },
      { name: 'Accounts', table: this.buildAccountsRows(data.accounts) },
    ];

    for (const s of sheets) {
      const ws = XLSX.utils.aoa_to_sheet([s.table.headers, ...s.table.rows]);
      XLSX.utils.book_append_sheet(wb, ws, s.name);
    }

    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    return new Uint8Array(out);
  }

  static triggerBrowserDownload(filename: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  static downloadCsvFile(filename: string, csvContent: string): void {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    this.triggerBrowserDownload(filename, blob);
  }

  static downloadExcelWorkbook(data: PortfolioExportDataset): string {
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `portfolio_export_${dateStr}.xlsx`;
    const buf = this.buildExcelWorkbookBuffer(data);
    const blob = new Blob([buf.buffer as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    this.triggerBrowserDownload(filename, blob);
    return filename;
  }
}
