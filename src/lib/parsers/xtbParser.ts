import * as XLSX from 'xlsx';
import type { AssetClass, BrokerId, CurrencyCode, CashLedgerTransaction, ClosedPosition } from '../../types/portfolio.js';
import type { FileSnapshot, IBrokerAdapter, IngestionResult } from '../../types/broker.js';
import type { DividendTransaction } from '../../types/dividend.js';
import { MarketPriceService } from '../services/marketPriceService.js';
import { CurrencyService } from '../services/currencyService.js';

export class XtbAdapter implements IBrokerAdapter {
  readonly id: BrokerId = 'XTB';
  readonly displayName = 'XTB (xStation)';
  readonly supportedExtensions = ['.xlsx', '.xls'];

  async canHandle(file: FileSnapshot): Promise<boolean> {
    try {
      const buffer = typeof file.data === 'string' 
        ? new TextEncoder().encode(file.data).buffer 
        : file.data;
      const wb = XLSX.read(buffer, { type: 'array', sheetRows: 25 });
      return wb.SheetNames.some(name => 
        name.toLowerCase().includes('open position') || 
        name.toLowerCase().includes('closed position') ||
        name.toLowerCase().includes('cash operation')
      );
    } catch {
      return false;
    }
  }

  async parse(file: FileSnapshot): Promise<IngestionResult> {
    const buffer = typeof file.data === 'string' 
      ? new TextEncoder().encode(file.data).buffer 
      : file.data;
    const wb = XLSX.read(buffer, { type: 'array', cellDates: true });

    let accountNumber = 'XTB-Account';
    let accountCurrency: CurrencyCode = 'CZK';
    const cashBalances: Record<CurrencyCode, number> = { CZK: 0, EUR: 0, USD: 0, GBP: 0 };
    const warnings: string[] = [];

    // Find Open Positions sheet
    const openSheetName = wb.SheetNames.find(s => s.toLowerCase().includes('open position'));
    if (!openSheetName) {
      throw new Error('XTB Statement is missing "Open Positions" sheet.');
    }

    const openSheet = wb.Sheets[openSheetName];
    const sheetData: any[][] = XLSX.utils.sheet_to_json(openSheet, { header: 1, raw: false, dateNF: 'yyyy-mm-dd hh:mm:ss' });

    // Step 1: Detect Metadata & Currency (Rows 1-10)
    for (let r = 0; r < Math.min(10, sheetData.length); r++) {
      const row = sheetData[r] || [];
      const rowStr = row.map(c => String(c ?? '')).join(' ');
      
      const accMatch = rowStr.match(/Account number[\s:]*([0-9]+)/i) || rowStr.match(/Account[\s:]*([0-9]+)/i);
      if (accMatch) {
        accountNumber = accMatch[1];
      }

      // Detect Account Currency from summary: "Open position value ... CZK/USD/EUR"
      const curMatch = rowStr.match(/Open position value.*?(CZK|USD|EUR|GBP)/i);
      if (curMatch) {
        accountCurrency = curMatch[1].toUpperCase() as CurrencyCode;
      }
    }

    // Step 2: Locate Header row (scan for "Ticker" and ("Volume" or "Instrument"))
    let headerIdx = -1;
    for (let r = 0; r < Math.min(25, sheetData.length); r++) {
      const row = (sheetData[r] || []).map(c => String(c ?? '').trim().toLowerCase());
      if (row.includes('ticker') && (row.includes('volume') || row.includes('category'))) {
        headerIdx = r;
        break;
      }
    }

    if (headerIdx === -1) {
      throw new Error('XTB Statement: Column headers not found in "Open Positions" sheet.');
    }

    const headers = (sheetData[headerIdx] || []).map(c => String(c ?? '').trim().toLowerCase());
    const col = {
      product: headers.indexOf('product'),
      instrument: headers.findIndex(h => h.includes('instrument') || h.includes('position')),
      ticker: headers.indexOf('ticker'),
      category: headers.indexOf('category'),
      type: headers.indexOf('type'),
      volume: headers.indexOf('volume'),
      value: headers.indexOf('value'),
      currentPrice: headers.findIndex(h => h.includes('current price')),
      openPrice: headers.findIndex(h => h.includes('open price')),
      openTime: headers.findIndex(h => h.includes('open time')),
      netProfit: headers.findIndex(h => h.includes('net profit')),
    };

    interface TempHolding {
      rawTicker: string;
      name: string;
      category: string;
      expectedVolume: number;
      reportedValue: number;
      reportedCurrentPrice?: number;
      lots: Array<{
        ticketId: string;
        type: 'BUY' | 'SELL';
        quantity: number;
        openPrice: number;
        openDateUtc: string;
        currentPrice?: number;
        netProfit?: number;
      }>;
    }

    const holdingsMap = new Map<string, TempHolding>();
    let currentHolding: TempHolding | null = null;

    for (let r = headerIdx + 1; r < sheetData.length; r++) {
      const row = sheetData[r];
      if (!row || row.every((c: any) => c === null || c === undefined || String(c).trim() === '')) {
        continue;
      }

      const rawProduct = String(row[col.product] ?? '').trim();
      const rawInstrument = String(row[col.instrument] ?? '').trim();
      const rawTicker = String(row[col.ticker] ?? '').trim();
      const rawCategory = String(row[col.category] ?? '').trim();
      const rawType = String(row[col.type] ?? '').trim().toUpperCase();

      const isTicketRow = rawType === 'BUY' || rawType === 'SELL' || /^[0-9]{6,}$/.test(rawInstrument);

      if (!isTicketRow) {
        // Summary row for an instrument
        const ticker = rawTicker || (rawInstrument.includes('.') ? rawInstrument : '');
        if (!ticker) continue;

        // In XTB, 'Instrument/Position' contains the human-readable name (e.g. 'Core S&P 500', 'Moneta', 'Erste')
        // while 'Product' is typically 'My Trades' or 'Investment Plans'
        const displayName = (rawInstrument && !rawInstrument.includes('.') && isNaN(Number(rawInstrument)))
          ? rawInstrument
          : (rawProduct && rawProduct !== 'My Trades' && rawProduct !== 'Investment Plans')
          ? rawProduct
          : rawInstrument || ticker;

        const volume = parseNumber(row[col.volume]);
        const value = parseNumber(row[col.value]);
        const curPrice = parseNumber(row[col.currentPrice]);

        const instrumentCurrency = inferInstrumentCurrency(ticker, accountCurrency);
        const impliedPrice = volume > 0 && value > 0 && instrumentCurrency === accountCurrency 
          ? value / volume 
          : undefined;

        currentHolding = {
          rawTicker: ticker,
          name: displayName,
          category: rawCategory,
          expectedVolume: volume,
          reportedValue: value,
          reportedCurrentPrice: curPrice > 0 ? curPrice : impliedPrice,
          lots: [],
        };
        holdingsMap.set(ticker, currentHolding);
      } else {
        // Individual Ticket Row
        const ticketId = rawInstrument || `xtb-${r}`;
        const ticker: string = rawTicker || (currentHolding ? currentHolding.rawTicker : 'UNKNOWN');
        const lotVol = parseNumber(row[col.volume]);
        const openPrice = parseNumber(row[col.openPrice]);
        const curPrice = parseNumber(row[col.currentPrice]);
        const netProfit = parseNumber(row[col.netProfit]);
        const openTime = parseDate(row[col.openTime]);

        if (!currentHolding || currentHolding.rawTicker !== ticker) {
          if (!holdingsMap.has(ticker)) {
            holdingsMap.set(ticker, {
              rawTicker: ticker,
              name: ticker,
              category: rawCategory || 'ETF',
              expectedVolume: lotVol,
              reportedValue: 0,
              reportedCurrentPrice: curPrice > 0 ? curPrice : undefined,
              lots: [],
            });
          }
          currentHolding = holdingsMap.get(ticker)!;
        }

        if (curPrice > 0 && !currentHolding.reportedCurrentPrice) {
          currentHolding.reportedCurrentPrice = curPrice;
        }

        currentHolding.lots.push({
          ticketId,
          type: rawType === 'SELL' ? 'SELL' : 'BUY',
          quantity: lotVol,
          openPrice,
          openDateUtc: openTime,
          currentPrice: curPrice > 0 ? curPrice : undefined,
          netProfit,
        });
      }
    }

    // Convert holdingsMap to final normalized output
    const finalHoldings: IngestionResult['holdings'] = [];
    const finalLots: IngestionResult['lots'] = [];

    for (const h of holdingsMap.values()) {
      const assetClass = mapCategory(h.category);
      const totalLotVol = h.lots.reduce((acc, l) => acc + l.quantity, 0);

      // Volume reconciliation check
      if (h.expectedVolume > 0 && Math.abs(totalLotVol - h.expectedVolume) > 1e-4) {
        warnings.push(`Instrument ${h.name} (${h.rawTicker}) volume mismatch: reported ${h.expectedVolume}, lot sum ${totalLotVol}`);
      }

      // If no individual lot rows existed, create a synthetic lot from summary row
      if (h.lots.length === 0 && h.expectedVolume > 0) {
        h.lots.push({
          ticketId: `synth-${h.rawTicker}`,
          type: 'BUY',
          quantity: h.expectedVolume,
          openPrice: 0,
          openDateUtc: new Date().toISOString(),
          currentPrice: h.reportedCurrentPrice,
        });
      }

      // Infer instrument currency from ticker suffix
      const instrumentCurrency = inferInstrumentCurrency(h.rawTicker, accountCurrency);

      finalHoldings.push({
        rawTicker: h.rawTicker,
        name: h.name,
        assetClass,
        instrumentCurrency,
        reportedCurrentPrice: h.reportedCurrentPrice,
        reportedValue: h.reportedValue,
      });

      for (const l of h.lots) {
        finalLots.push({
          ticketId: l.ticketId,
          holdingRawTicker: h.rawTicker,
          type: l.type,
          quantity: l.quantity,
          openPrice: l.openPrice,
          openDateUtc: l.openDateUtc,
          instrumentCurrency,
          reportedCurrentPrice: l.currentPrice,
          reportedNetProfit: l.netProfit,
        });
      }
    }

    // Parse Cash Operations if sheet exists
    const cashOps: IngestionResult['cashOperations'] = [];
    const parsedDividends: DividendTransaction[] = [];
    const cashSheetName = wb.SheetNames.find(s => s.toLowerCase().includes('cash operation'));
    if (cashSheetName) {
      const cashSheet = wb.Sheets[cashSheetName];
      const cashData: any[][] = XLSX.utils.sheet_to_json(cashSheet, { header: 1, raw: false });
      
      let cashHeaderIdx = -1;
      for (let r = 0; r < Math.min(15, cashData.length); r++) {
        const row = (cashData[r] || []).map(c => String(c ?? '').trim().toLowerCase());
        if (row.includes('amount') || row.includes('type')) {
          cashHeaderIdx = r;
          break;
        }
      }

      const rawDividends: Array<{ id: string; ticker: string; comment: string; amount: number; timeUtc: string; timeMs: number }> = [];
      const rawTaxes: Array<{ id: string; ticker: string; comment: string; amount: number; timeUtc: string; timeMs: number }> = [];

      if (cashHeaderIdx !== -1) {
        const headers = cashData[cashHeaderIdx].map(c => String(c ?? '').trim().toLowerCase());
        const cType = headers.indexOf('type');
        const cTicker = headers.indexOf('ticker');
        const cTime = headers.indexOf('time');
        const cAmount = headers.indexOf('amount');
        const cId = headers.indexOf('id');
        const cComment = headers.indexOf('comment');

        for (let r = cashHeaderIdx + 1; r < cashData.length; r++) {
          const row = cashData[r];
          if (!row || row.length === 0) continue;

          const typeStr = String(row[cType] ?? '').trim().toLowerCase();
          const amount = parseNumber(row[cAmount]);
          const time = parseDate(row[cTime]);
          const timeMs = new Date(time).getTime();
          const id = String(row[cId] ?? `cash-${r}`);
          const comment = String(row[cComment] ?? '');
          const rowTicker = cTicker !== -1 ? String(row[cTicker] ?? '').trim() : '';

          let opType: CashLedgerTransaction['type'] = 'OTHER';
          if (typeStr.includes('dividend')) {
            opType = 'DIVIDEND';
            rawDividends.push({ id, ticker: rowTicker, comment, amount, timeUtc: time, timeMs });
          } else if (typeStr.includes('tax') || typeStr.includes('wht') || typeStr.includes('withholding')) {
            opType = 'TAX';
            rawTaxes.push({ id, ticker: rowTicker, comment, amount, timeUtc: time, timeMs });
          } else if (typeStr.includes('interest')) opType = 'INTEREST';
          else if (typeStr.includes('transfer')) opType = 'TRANSFER';
          else if (typeStr.includes('deposit')) opType = 'DEPOSIT';
          else if (typeStr.includes('withdrawal')) opType = 'WITHDRAWAL';

          cashOps.push({
            id,
            accountId: `xtb-${accountNumber}`,
            type: opType,
            amount,
            currency: accountCurrency,
            timeUtc: time,
            comment,
          });
        }
      }

      // Pair Gross Dividends with Withholding Taxes
      const usedTaxIndices = new Set<number>();

      for (const div of rawDividends) {
        let matchedTaxIdx = -1;
        let minTimeDiff = Infinity;

        // Try exact ticker match first, within 48h
        for (let tIdx = 0; tIdx < rawTaxes.length; tIdx++) {
          if (usedTaxIndices.has(tIdx)) continue;
          const tax = rawTaxes[tIdx];
          const tickerMatch = (div.ticker && tax.ticker && div.ticker.toUpperCase() === tax.ticker.toUpperCase()) ||
            (div.ticker && tax.comment.toUpperCase().includes(div.ticker.toUpperCase()));

          if (tickerMatch) {
            const diff = Math.abs(div.timeMs - tax.timeMs);
            if (diff <= 48 * 3600 * 1000 && diff < minTimeDiff) {
              minTimeDiff = diff;
              matchedTaxIdx = tIdx;
            }
          }
        }

        let taxAmount = 0;
        if (matchedTaxIdx !== -1) {
          usedTaxIndices.add(matchedTaxIdx);
          taxAmount = Math.abs(rawTaxes[matchedTaxIdx].amount);
        }

        const gross = Math.max(0, div.amount);
        const net = Math.max(0, gross - taxAmount);
        const resolvedTicker = div.ticker || div.comment.split(/\s+/)[0] || 'UNKNOWN';
        const normTicker = MarketPriceService.normalizeTicker(resolvedTicker);
        const dividendCurrency = inferDividendCurrency(resolvedTicker, div.comment, accountCurrency);
        const fxToCZK = CurrencyService.getRate(dividendCurrency, 'CZK');

        parsedDividends.push({
          id: `div_xtb_${accountNumber}_${div.id}`,
          profileId: '', // Assigned by importer/store
          accountId: `xtb-${accountNumber}`,
          brokerId: 'XTB',
          rawTicker: resolvedTicker,
          normalizedTicker: normTicker,
          paymentDateUtc: div.timeUtc,
          yearMonth: div.timeUtc.substring(0, 7),
          grossAmount: gross,
          withholdingTax: taxAmount,
          netAmount: net,
          currency: dividendCurrency,
          fxRateToCZK: fxToCZK,
          grossAmountCZK: Math.round(gross * fxToCZK * 100) / 100,
          withholdingTaxCZK: Math.round(taxAmount * fxToCZK * 100) / 100,
          netAmountCZK: Math.round(net * fxToCZK * 100) / 100,
          comment: div.comment,
        });
      }
    }

    // Step 5: Parse Closed Positions sheet (if present)
    const closedPositions: ClosedPosition[] = [];
    const closedSheetName = wb.SheetNames.find(s => s.toLowerCase().includes('closed position'));
    if (closedSheetName) {
      const closedSheet = wb.Sheets[closedSheetName];
      const closedRows: any[][] = XLSX.utils.sheet_to_json(closedSheet, {
        header: 1,
        raw: false,
        dateNF: 'yyyy-mm-dd hh:mm:ss',
      });

      // Find header row in Closed Positions sheet
      let closedHeaderIdx = -1;
      for (let r = 0; r < Math.min(25, closedRows.length); r++) {
        const row = (closedRows[r] || []).map(c => String(c ?? '').trim().toLowerCase());
        if (row.includes('ticker') && (row.includes('close price') || row.includes('profit/loss') || row.includes('position id'))) {
          closedHeaderIdx = r;
          break;
        }
      }

      if (closedHeaderIdx >= 0) {
        const cHeaders = (closedRows[closedHeaderIdx] || []).map(c => String(c ?? '').trim().toLowerCase());
        const cCol = {
          instrument: cHeaders.findIndex(h => h.includes('instrument') || h.includes('product')),
          ticker: cHeaders.indexOf('ticker'),
          category: cHeaders.indexOf('category'),
          type: cHeaders.indexOf('type'),
          volume: cHeaders.indexOf('volume'),
          openPrice: cHeaders.findIndex(h => h.includes('open price')),
          openTime: cHeaders.findIndex(h => h.includes('open time')),
          closePrice: cHeaders.findIndex(h => h.includes('close price')),
          closeTime: cHeaders.findIndex(h => h.includes('close time')),
          profit: cHeaders.findIndex(h => h.includes('profit/loss') || h.includes('profit')),
          purchaseValue: cHeaders.findIndex(h => h.includes('purchase value')),
          saleValue: cHeaders.findIndex(h => h.includes('sale value')),
          commission: cHeaders.indexOf('commission'),
          positionId: cHeaders.findIndex(h => h.includes('position id') || h.includes('position')),
          comment: cHeaders.indexOf('comment'),
        };

        for (let r = closedHeaderIdx + 1; r < closedRows.length; r++) {
          const row = closedRows[r] || [];
          const rawTicker = String(row[cCol.ticker] ?? '').trim();
          if (!rawTicker) continue;

          const rawInstrument = String(row[cCol.instrument] ?? rawTicker).trim();
          const rawCategory = String(row[cCol.category] ?? 'STOCK').trim();
          const volume = parseNumber(row[cCol.volume]);
          const openPrice = parseNumber(row[cCol.openPrice]);
          const closePrice = parseNumber(row[cCol.closePrice]);
          const openTime = parseDate(row[cCol.openTime]);
          const closeTime = parseDate(row[cCol.closeTime]);
          const profitNative = parseNumber(row[cCol.profit]);
          const purchaseValNative = parseNumber(row[cCol.purchaseValue]) || (volume * openPrice);
          const saleValNative = parseNumber(row[cCol.saleValue]) || (volume * closePrice);
          const commissionNative = parseNumber(row[cCol.commission]);
          const positionId = String(row[cCol.positionId] ?? `close-${r}`).trim();
          const comment = String(row[cCol.comment] ?? '').trim();

          const instCurrency = inferInstrumentCurrency(rawTicker, accountCurrency);
          const assetClass = mapCategory(rawCategory);
          const normalizedTicker = MarketPriceService.normalizeTicker(rawTicker);

          // Calculate holding period in days
          const openMs = new Date(openTime).getTime();
          const closeMs = new Date(closeTime).getTime();
          const holdingPeriodDays = Math.max(0, Math.round((closeMs - openMs) / (24 * 3600 * 1000)));

          // Czech 3-Year Time Test exemption (§ 4 odst. 1 písm. w) ZDP)
          // 3 years = 1096 days (including leap year)
          const isTimeTestExempt = holdingPeriodDays >= 1096;

          // Conversion to CZK (target currency)
          const fxRateToCZK = CurrencyService.getRate(instCurrency, 'CZK');
          const purchaseTarget = purchaseValNative * fxRateToCZK;
          const saleTarget = saleValNative * fxRateToCZK;
          const profitTarget = profitNative * fxRateToCZK;
          const commissionTarget = commissionNative * fxRateToCZK;

          // Profit percentage
          const profitPercent = purchaseValNative > 0
            ? Math.round((profitNative / purchaseValNative) * 10000) / 100
            : 0;

          // Estimated 15% tax saved if exempt
          const estimatedTaxSaved = isTimeTestExempt && profitTarget > 0 ? profitTarget * 0.15 : 0;

          closedPositions.push({
            id: `xtb-${accountNumber}-close-${positionId}`,
            accountId: `xtb-${accountNumber}`,
            brokerId: 'XTB',
            rawTicker,
            normalizedTicker,
            name: rawInstrument,
            assetClass,
            instrumentCurrency: instCurrency,
            volume,
            openPrice,
            openDateUtc: openTime,
            closePrice,
            closeDateUtc: closeTime,
            holdingPeriodDays,
            purchaseValueNative: purchaseValNative,
            saleValueNative: saleValNative,
            profitNative,
            profitPercent,
            commissionNative,
            purchaseValueTarget: Math.round(purchaseTarget * 100) / 100,
            saleValueTarget: Math.round(saleTarget * 100) / 100,
            profitTarget: Math.round(profitTarget * 100) / 100,
            commissionTarget: Math.round(commissionTarget * 100) / 100,
            isTimeTestExempt,
            estimatedTaxSavedTarget: Math.round(estimatedTaxSaved * 100) / 100,
            comment,
          });
        }
      }
    }

    return {
      account: {
        brokerId: 'XTB',
        accountNumber,
        accountName: `XTB ${accountCurrency} (${accountNumber})`,
        baseCurrency: accountCurrency,
        cashBalances,
      },
      holdings: finalHoldings,
      lots: finalLots,
      cashOperations: cashOps,
      dividends: parsedDividends,
      closedPositions,
      warnings,
    };
  }
}

function parseNumber(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  const str = String(val).replace(/[\s\xa0]/g, '').replace(',', '.');
  const num = parseFloat(str);
  return isNaN(num) ? 0 : num;
}

function parseDate(val: any): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  const d = new Date(val);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapCategory(cat: string): AssetClass {
  const c = cat.toUpperCase();
  if (c.includes('ETF')) return 'ETF';
  if (c.includes('STOCK') || c.includes('STC')) return 'EQUITY';
  if (c.includes('ETC') || c.includes('GOLD') || c.includes('COMMODITY')) return 'COMMODITY';
  if (c.includes('CRYPTO')) return 'CRYPTO';
  if (c.includes('BOND')) return 'BOND';
  return 'EQUITY';
}

function inferInstrumentCurrency(ticker: string, fallback: CurrencyCode): CurrencyCode {
  const t = ticker.toUpperCase();
  if (t.endsWith('.US')) return 'USD';
  if (t.endsWith('.CZ') || t.endsWith('.PR')) return 'CZK';
  if (t.endsWith('.DE') || t.endsWith('.NL') || t.endsWith('.FR') || t.endsWith('.IT') || t.endsWith('.ES')) return 'EUR';
  if (t.endsWith('.UK') || t.endsWith('.L')) {
    // E.g. VUAA.UK or IGLN.UK can trade in USD on LSE, or EGLN in EUR/USD
    // We default to accountCurrency or USD
    return fallback === 'USD' ? 'USD' : fallback === 'EUR' ? 'EUR' : 'USD';
  }
  return fallback;
}

function inferDividendCurrency(ticker: string, comment: string, fallback: CurrencyCode): CurrencyCode {
  if (comment) {
    const match = comment.match(/\b(USD|EUR|CZK|GBP)\b/i);
    if (match) return match[1].toUpperCase() as CurrencyCode;
  }
  const t = ticker.toUpperCase().trim();
  if (t.endsWith('.US')) return 'USD';
  if (t.endsWith('.CZ') || t.endsWith('.PR')) return 'CZK';
  if (t.endsWith('.DE') || t.endsWith('.NL') || t.endsWith('.FR') || t.endsWith('.IT') || t.endsWith('.ES') || t.endsWith('.EU')) return 'EUR';
  if (t.endsWith('.UK') || t.endsWith('.L')) return 'GBP';
  return fallback;
}
