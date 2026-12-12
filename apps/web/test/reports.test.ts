import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { extractText, getDocumentProxy } from 'unpdf';
import { cashFlow, compare, figures, formatRupees, growth, periods, spendSeries, type LedgerDay } from '@kanjo/core';
import type { Insights, TransactionRow } from '@/server/insights';
import { summaryXlsx, transactionsXlsx, trialXlsx, type ReportMeta } from '@/server/reports/xlsx';
import { summaryPdf, transactionsPdf, trialPdf } from '@/server/reports/pdf';

// The owner's exports, built from made-up books and read back: Excel amounts are numbers that add up, PDFs carry the ₹
// and Indian grouping.

const meta: ReportMeta = {
  outlet: 'Test outlet',
  from: '2026-08-03',
  to: '2026-08-30',
  by: 'Vikram',
  at: new Date('2026-08-31T09:00:00Z'),
};
const L = (
  day: string,
  entry_type: string,
  account_code: string,
  debit_kobo: number,
  credit_kobo: number,
): LedgerDay => ({ day, entry_type, account_code, debit_kobo, credit_kobo });
const days = periods(meta.from, meta.to, 'day').map((p) => p.from);
const rows: LedgerDay[] = days
  .flatMap((d, i) => [
    L(d, 'sales', '1000', 50000000 + i * 100000, 0),
    L(d, 'sales', '1020', 100000000, 0),
    L(d, 'sales', '4000', 0, 150000000 + i * 100000),
    L(d, 'purchase', '5000', 45000000, 0),
    L(d, 'purchase', '1000', 0, 45000000),
  ])
  .concat([L('2026-08-28', 'cost', '6200', 480000000, 0), L('2026-08-28', 'cost', '1020', 0, 480000000)]);

function sample(): Insights {
  const ps = periods(meta.from, meta.to, 'week');
  const g = growth(rows, [], ps, 'week');
  const flow = cashFlow(rows, { cash: 10000000, bank: 200000000 }, ps, 'week');
  const totals = figures(rows, []),
    before = figures([], []);
  return {
    range: { kind: 'custom', from: meta.from, to: meta.to, grain: 'week' },
    previous: { kind: 'custom', from: '2026-07-06', to: '2026-08-02', grain: 'week' },
    periods: ps,
    growth: g,
    previousGrowth: [],
    flow,
    spend: spendSeries(g),
    totals,
    before,
    tiles: {
      netSales: compare(totals.netSales, null),
      profit: compare(totals.profit, null),
      purchaseToSales: compare(totals.purchaseToSalesBp, null),
      avgSpend: compare(null, null),
    },
    opening: { cash: 10000000, bank: 200000000 },
    closing: { cash: flow.at(-1)!.cash, bank: flow.at(-1)!.bank },
    due: [],
    dueTotal: 0,
    salesPeriods: g.length,
  };
}
const pdfText = async (buf: Uint8Array) => {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  return { pages: pdf.numPages, text: (await extractText(pdf, { mergePages: true })).text };
};
const rupees = (k: number) => k / 100;
/** exceljs types its input with an older Buffer; the bytes are the same. */
const open = async (buf: Uint8Array) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
};

describe('the summary export', () => {
  it('is an Excel file whose amounts are numbers that add up', async () => {
    const d = sample();
    const wb = await open(await summaryXlsx(meta, d));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Summary', 'By period', 'Cash flow']);
    const s = wb.getWorksheet('Summary')!;
    expect(s.getCell('B6').value).toBe(rupees(d.totals.netSales));
    expect(s.getColumn(2).numFmt).toContain('₹');
    const by = wb.getWorksheet('By period')!;
    const periodsSales = d.growth.map((_, i) => by.getCell(`B${6 + i}`).value as number);
    expect(periodsSales.reduce((t, x) => t + x, 0)).toBeCloseTo(rupees(d.totals.netSales), 2);
    expect(by.getCell(`B${6 + d.growth.length}`).value).toBe(rupees(d.totals.netSales));
  });
  it('is a PDF with the rupee sign, the period and the net sales in Indian grouping', async () => {
    const d = sample();
    const buf = await summaryPdf(meta, d);
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
    const { text } = await pdfText(buf);
    expect(text).toContain('₹');
    expect(text).toContain('3 Aug 2026 to 30 Aug 2026');
    expect(formatRupees(d.totals.netSales)).toBe('₹4,23,78,000');
    expect(text.replace(/\s+/g, '')).toContain('4,23,78,000');
  });
});

describe('every transaction', () => {
  const many: TransactionRow[] = Array.from({ length: 1500 }, (_, i) => ({
    entryId: 1000 + Math.floor(i / 3),
    day: days[i % days.length]!,
    postedOn: days[i % days.length]!,
    type: 'Purchase bill',
    memo: `Fresh Farm Vegetables INV-${4000 + i}`,
    postedBy: 'Receiver',
    postedAt: '2026-08-10T09:30:00Z',
    account: i % 3 ? '2000' : '5000',
    accountName: i % 3 ? 'Accounts payable' : 'Purchases',
    supplier: i % 3 ? 'Fresh Farm Vegetables' : '',
    debit: i % 3 ? 0 : 1234500,
    credit: i % 3 ? 617250 : 0,
    note: '',
  }));
  it('fits 1,500 lines in Excel with totals that match', async () => {
    const wb = await open(await transactionsXlsx(meta, many));
    const ws = wb.getWorksheet('Transactions')!;
    expect(ws.rowCount).toBe(5 + 1500 + 1);
    expect(ws.getCell(`H${5 + 1500 + 1}`).value).toBe(rupees(many.reduce((t, r) => t + r.debit, 0)));
    expect(ws.getCell('A6').value).toBeInstanceOf(Date);
  });
  it('flows 1,500 lines across pages in a PDF', async () => {
    const buf = await transactionsPdf(meta, many);
    const { pages, text } = await pdfText(buf);
    expect(pages).toBeGreaterThan(10);
    expect(text).toContain('INV-5499');
  }, 60_000);
});

describe('the trial balance', () => {
  it('balances in both formats', async () => {
    const tb = {
      lines: [
        { code: '1000', name: 'Cash on hand', debit: 5000000, credit: 0 },
        { code: '3900', name: 'Retained earnings', debit: 0, credit: 5000000 },
      ],
      debits: 5000000,
      credits: 5000000,
    };
    const wb = await open(await trialXlsx(meta, tb));
    expect(wb.getWorksheet('Trial balance')!.getCell('C8').value).toBe(50000);
    expect((await pdfText(await trialPdf(meta, tb))).text).toContain('Debits equal credits');
  });
});
