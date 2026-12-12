import { ACCOUNTS, type AccountCode } from './accounts';
import { basisPoints, formatRupees, kobo } from './money';
import type { EntryType } from './posting';
import { HEAD_CODES, HEAD_NAMES } from './insights';
import { ledgerNetSales, perCover, serviceCharge, splitGst } from './sales';

// The reports the owner and the accountant trust (Phase 4): the month's profit adjusted for the stock on hand, the GST
// summary in the return's shape, the registers an accountant asks for, and the owner's morning summary. All of it is
// read from posted entries: nothing here is stored or estimated.

/** What an entry type is called, on every screen and in every export. */
export const ENTRY_TYPE_NAMES: Record<EntryType, string> = {
  opening: 'Opening balances',
  purchase: 'Purchase bill',
  credit_note: 'Credit note',
  payment: 'Supplier payment',
  advance: 'Supplier advance',
  cost: 'Cost',
  sales: 'Sales day',
  settlement: 'Settlement',
  cash_count: 'Cash count',
  banking: 'Cash banked',
  adjustment: 'Adjustment',
  reversal: 'Reversal',
  stock_count: 'Stock count',
  input_gst: 'Input GST',
};

export const accountName = (code: string) => ACCOUNTS[code as AccountCode]?.name ?? code;

/** A journal line as the database returns it. */
export interface BookLine {
  account_code: string;
  supplier_id?: string | null;
  debit_kobo: number;
  credit_kobo: number;
}
/** A posted entry with its lines. */
export interface BookEntry {
  id: number;
  business_date: string;
  entry_type: EntryType;
  memo: string;
  linked_business_date?: string | null;
  journal_lines: BookLine[];
}

const debitNet = (lines: readonly BookLine[], on: (c: string) => boolean) =>
  lines.reduce((t, l) => (on(l.account_code) ? t + l.debit_kobo - l.credit_kobo : t), 0);
const creditNet = (lines: readonly BookLine[], on: (c: string) => boolean) => -debitNet(lines, on);
const is =
  (...codes: string[]) =>
  (c: string) =>
    codes.includes(c);

// ---------------------------------------------------------------- the month's profit

/** Whether the month's stock was counted: a count, the plain word that it wasn't, or nothing yet. */
export type StockState = { counted: true; value: number } | { counted: false; note: string } | null;

export interface PnlRow {
  key: string;
  label: string;
  amount: number;
  /** The accounts the figure comes from, so the screen can open their entries. */
  accounts: string[];
  kind: 'income' | 'cost' | 'subtotal' | 'total';
  indent?: boolean;
}

export interface Pnl {
  rows: PnlRow[];
  netSales: number;
  service: number;
  purchases: number;
  stockChange: number;
  waste: number;
  costOfSales: number;
  grossProfit: number;
  operating: number;
  profit: number;
  /** Cost of sales over net sales: the food cost, adjusted for stock when it was counted. */
  foodCostBp: number | null;
  stock: StockState;
  /** Without a count, purchases stand for what was used: the food cost is only as right as the stock was steady. */
  stockNote: string;
}

/**
 * The month's profit and loss. Cost of sales is purchases (5000) plus the stock change (5100: negative when the count
 * found more stock than the books held) plus waste (5200). The same figures as Insights: net sales and service charge
 * from sales.ts, costs by the same heads.
 */
export function monthPnl(lines: readonly BookLine[], stock: StockState): Pnl {
  const netSales = ledgerNetSales(lines);
  const service = serviceCharge(lines);
  const purchases = debitNet(lines, is('5000'));
  const stockChange = debitNet(lines, is('5100'));
  const waste = debitNet(lines, is('5200'));
  const costOfSales = purchases + stockChange + waste;
  const grossProfit = netSales + service - costOfSales;
  const heads = HEAD_CODES.map((h) => ({ h, amount: debitNet(lines, is(h)) })).filter((x) => x.amount !== 0);
  const operating = heads.reduce((t, x) => t + x.amount, 0);
  const profit = grossProfit - operating;
  const rows: PnlRow[] = [
    { key: 'net', label: 'Net sales', amount: netSales, accounts: ['4000', '4900'], kind: 'income' },
    { key: 'service', label: 'Service charge', amount: service, accounts: ['4100'], kind: 'income' },
    { key: 'purchases', label: 'Purchases', amount: purchases, accounts: ['5000'], kind: 'cost', indent: true },
    ...(stockChange
      ? [
          {
            key: 'stock',
            label: stockChange < 0 ? 'Less stock built up' : 'Add stock used from before',
            amount: stockChange,
            accounts: ['5100'],
            kind: 'cost' as const,
            indent: true,
          },
        ]
      : []),
    ...(waste
      ? [
          {
            key: 'waste',
            label: ACCOUNTS['5200'].name,
            amount: waste,
            accounts: ['5200'],
            kind: 'cost' as const,
            indent: true,
          },
        ]
      : []),
    { key: 'cos', label: 'Cost of sales', amount: costOfSales, accounts: ['5000', '5100', '5200'], kind: 'subtotal' },
    { key: 'gross', label: 'Gross profit', amount: grossProfit, accounts: [], kind: 'subtotal' },
    ...heads.map((x) => ({
      key: `h${x.h}`,
      label: HEAD_NAMES[x.h] ?? accountName(x.h),
      amount: x.amount,
      accounts: [x.h],
      kind: 'cost' as const,
      indent: true,
    })),
    { key: 'operating', label: 'Running costs', amount: operating, accounts: heads.map((x) => x.h), kind: 'subtotal' },
    { key: 'profit', label: profit >= 0 ? 'Profit' : 'Loss', amount: profit, accounts: [], kind: 'total' },
  ];
  return {
    rows,
    netSales,
    service,
    purchases,
    stockChange,
    waste,
    costOfSales,
    grossProfit,
    operating,
    profit,
    foodCostBp: netSales > 0 ? basisPoints(costOfSales, netSales) : null,
    stock,
    stockNote:
      stock === null
        ? 'The stock isn’t counted yet: purchases stand for what was used.'
        : stock.counted
          ? `Adjusted for the stock counted, ${formatRupees(stock.value)} at cost.`
          : `Stock not counted: purchases stand for what was used. ${stock.note}`,
  };
}

// ---------------------------------------------------------------- GST, in the return's shape

/** A purchase bill's GST, as the accountant typed it from the bill. */
export interface BillGst {
  document_id: number;
  business_date: string;
  supplier: string;
  supplier_gstin: string | null;
  invoice_no: string | null;
  bill_kobo: number;
  taxable_kobo: number;
  cgst_kobo: number;
  sgst_kobo: number;
  igst_kobo: number;
  claimed: boolean;
}

export interface GstLine {
  key: string;
  label: string;
  taxable?: number;
  cgst: number;
  sgst: number;
  igst: number;
  vat?: number;
  accounts: string[];
  note?: string;
}
export interface GstSummary {
  claims: boolean;
  outward: GstLine[]; // 3.1: what was sold and the tax charged on it
  platformSales: number; // 3.1.1: orders through Swiggy, Zomato and District, whose GST the platform pays (9(5))
  inputs: GstLine[]; // 4: input credit
  payable: { cgst: number; sgst: number; igst: number };
  /** Input credit left over, carried to next month. */
  carried: { cgst: number; sgst: number; igst: number };
  credits: { tcs: number; tds: number };
  notes: string[];
}

/**
 * The month's GST, shaped like the GSTR-3B: tax charged on the sales (by the sales days' entries), less what the
 * platforms paid for their orders under section 9(5) (taken back in their payouts), the input credit when the outlet
 * claims it, and the TCS and TDS the platforms deducted. A draft for the accountant, who files.
 */
export function gstSummary(i: {
  entries: readonly BookEntry[];
  claims: boolean;
  bills: readonly BillGst[];
  platformSales: number;
  /**
   * The month's platform orders as the GSTR-1 reads them: their value before tax, and the GST inside them, which the
   * platform pays under section 9(5). Given, the return takes them by the orders of the month (as the GSTR-1 does, so
   * the two agree); without it, by the payouts recorded in the month.
   */
  platform?: { taxable: number; cgst: number; sgst: number };
}): GstSummary {
  const of = (types: EntryType[]) =>
    i.entries.filter((e) => types.includes(e.entry_type)).flatMap((e) => e.journal_lines);
  const sales = of(['sales']);
  const payouts = i.entries.filter((e) => e.entry_type === 'settlement').flatMap((e) => e.journal_lines);
  const all = i.entries.flatMap((e) => e.journal_lines);
  const taxable = ledgerNetSales(sales) + serviceCharge(sales);
  const charged = {
    cgst: creditNet(sales, is('2310')),
    sgst: creditNet(sales, is('2320')),
    vat: creditNet(sales, is('2330')),
  };
  const unsplit = creditNet(sales, is('2300'));
  // The platform's 9(5) GST comes back out of 2310 and 2320 in its payout.
  const byPlatform = { cgst: debitNet(payouts, is('2310')), sgst: debitNet(payouts, is('2320')) };
  // Anything else on the tax accounts in the month: adjustments, corrections of the old 2300.
  const otherCgst = creditNet(all, is('2310')) - charged.cgst + byPlatform.cgst;
  const otherSgst = creditNet(all, is('2320')) - charged.sgst + byPlatform.sgst;
  const outward: GstLine[] = [
    {
      key: 'sales',
      label: 'Sales, with the tax charged on them',
      taxable,
      cgst: charged.cgst,
      sgst: charged.sgst,
      igst: 0,
      vat: charged.vat,
      accounts: ['4000', '4100', '4900', '2310', '2320', '2330'],
    },
    ...(i.platform
      ? i.platform.cgst || i.platform.sgst
        ? [
            {
              key: 'platform',
              label: 'Less GST the platforms pay on their orders, section 9(5)',
              taxable: -i.platform.taxable,
              cgst: -i.platform.cgst,
              sgst: -i.platform.sgst,
              igst: 0,
              accounts: ['1110', '1120', '1130'],
              note: 'The GST inside this month’s platform orders, as in the GSTR-1',
            },
          ]
        : []
      : byPlatform.cgst || byPlatform.sgst
        ? [
            {
              key: 'platform',
              label: 'Less GST the platforms paid on their orders, section 9(5)',
              cgst: -byPlatform.cgst,
              sgst: -byPlatform.sgst,
              igst: 0,
              accounts: ['2310', '2320'],
              note: 'Taken back in the payouts recorded this month',
            },
          ]
        : []),
    ...(otherCgst || otherSgst
      ? [
          {
            key: 'other',
            label: 'Adjustments to the tax this month',
            cgst: otherCgst,
            sgst: otherSgst,
            igst: 0,
            accounts: ['2310', '2320'],
          },
        ]
      : []),
  ];
  const outCgst = outward.reduce((t, l) => t + l.cgst, 0),
    outSgst = outward.reduce((t, l) => t + l.sgst, 0);

  const claimedBills = i.bills.filter((b) => b.claimed);
  const billTax = {
    cgst: claimedBills.reduce((t, b) => t + b.cgst_kobo, 0),
    sgst: claimedBills.reduce((t, b) => t + b.sgst_kobo, 0),
    igst: claimedBills.reduce((t, b) => t + b.igst_kobo, 0),
  };
  // Other input credit in 1300: the GST on card fees and platform commission. Its head isn't on the statement, so it is
  // shown split evenly, as the accountant is likely to file it; they check the invoices.
  const otherInput =
    debitNet(
      all.filter((l) => l.account_code === '1300'),
      () => true,
    ) -
    (billTax.cgst + billTax.sgst + billTax.igst);
  const otherSplit = otherInput > 0 ? splitGst(otherInput) : { cgst: kobo(0), sgst: kobo(0) };
  const inputs: GstLine[] = i.claims
    ? [
        {
          key: 'bills',
          label: `Purchase bills (${claimedBills.length})`,
          taxable: claimedBills.reduce((t, b) => t + b.taxable_kobo, 0),
          ...billTax,
          accounts: ['1300'],
        },
        ...(otherInput > 0
          ? [
              {
                key: 'fees',
                label: 'Card fees and platform commission',
                cgst: otherSplit.cgst,
                sgst: otherSplit.sgst,
                igst: 0,
                accounts: ['1300'],
                note: 'Split evenly here: check the head on each invoice',
              },
            ]
          : []),
      ]
    : [];
  const inCgst = inputs.reduce((t, l) => t + l.cgst, 0),
    inSgst = inputs.reduce((t, l) => t + l.sgst, 0),
    inIgst = inputs.reduce((t, l) => t + l.igst, 0);
  // IGST credit is used against CGST and SGST in turn; the rest is paid in cash.
  let cgst = outCgst - inCgst,
    sgst = outSgst - inSgst,
    igstLeft = inIgst;
  const offsetWithIgst = (owed: number) => {
    const used = Math.min(Math.max(owed, 0), igstLeft);
    igstLeft -= used;
    return owed - used;
  };
  cgst = offsetWithIgst(cgst);
  sgst = offsetWithIgst(sgst);

  const notes: string[] = [];
  if (!i.claims)
    notes.push(
      'This outlet doesn’t claim input credit (restaurants charging 5% GST can’t): the GST on purchases stays part of their cost.',
    );
  if (!i.claims && debitNet(all, is('1300')) > 0)
    notes.push(
      `${formatRupees(debitNet(all, is('1300')))} of GST on fees and commission sits in input credit (1300) this month: with no claim, the accountant moves it to costs.`,
    );
  if (charged.vat)
    notes.push(
      'VAT is on liquor, filed with the state, not in the GST return; the liquor sales are in the sales figure too.',
    );
  if (unsplit) notes.push(`${formatRupees(unsplit)} of tax in the month was posted before the CGST and SGST split.`);
  if (i.platform ? i.platform.taxable : i.platformSales)
    notes.push(
      i.platform
        ? 'Orders through the platforms are in table 3.1.1 at their value before tax, and their GST is out of 3.1: the platform pays it. The same figures as the GSTR-1’s table 14.'
        : 'Orders through the platforms are reported in table 3.1.1 at their value; the platform pays their GST.',
    );
  return {
    claims: i.claims,
    outward,
    platformSales: i.platform ? i.platform.taxable : i.platformSales,
    inputs,
    payable: { cgst: Math.max(cgst, 0), sgst: Math.max(sgst, 0), igst: 0 },
    carried: { cgst: Math.max(-cgst, 0), sgst: Math.max(-sgst, 0), igst: igstLeft },
    credits: { tcs: debitNet(all, is('1320')), tds: debitNet(all, is('1310')) },
    notes,
  };
}

// ---------------------------------------------------------------- tables: the registers and their files

export type ColumnKind = 'text' | 'date' | 'money' | 'int';
export interface ReportColumn {
  key: string;
  header: string;
  kind: ColumnKind;
  width?: number;
}
export type ReportCell = string | number | null;
export interface ReportTable {
  name: string;
  title: string;
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  totals?: Record<string, ReportCell>;
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const dmy = (iso: string) => iso.split('-').reverse().join('/');
/** Rupees as a plain number with two places, no grouping: what a spreadsheet reads as a number. */
export const plainFigure = (k: number) =>
  `${k < 0 ? '-' : ''}${Math.floor(Math.abs(k) / 100)}.${String(Math.abs(k) % 100).padStart(2, '0')}`;

/** A table as a CSV: dates as DD/MM/YYYY, money in rupees with two places. */
export function tableCsv(t: ReportTable): string {
  const fmt = (c: ReportColumn, v: ReportCell) =>
    v === null || v === undefined
      ? ''
      : c.kind === 'money'
        ? plainFigure(Number(v))
        : c.kind === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
          ? dmy(v)
          : String(v);
  const line = (r: Record<string, ReportCell>) => t.columns.map((c) => csvCell(fmt(c, r[c.key] ?? null))).join(',');
  return (
    [
      t.columns.map((c) => csvCell(c.header)).join(','),
      ...t.rows.map(line),
      ...(t.totals ? [line(t.totals)] : []),
    ].join('\n') + '\n'
  );
}

const sumOf = (rows: Record<string, ReportCell>[], key: string) =>
  rows.reduce((t, r) => t + (typeof r[key] === 'number' ? (r[key] as number) : 0), 0);
const totalsFor = (t: Omit<ReportTable, 'totals'>, label: string, keys: string[]): Record<string, ReportCell> => ({
  [t.columns[0]!.key]: label,
  ...Object.fromEntries(keys.map((k) => [k, sumOf(t.rows, k)])),
});

/** The trial balance at a day: every account with a balance, on the side it falls. */
export function trialBalanceTable(
  balances: readonly { account_code: string; debit_kobo: number; credit_kobo: number }[],
  asOf: string,
): ReportTable {
  const rows = balances
    .map((b) => ({ code: b.account_code, account: accountName(b.account_code), net: b.debit_kobo - b.credit_kobo }))
    .filter((b) => b.net !== 0)
    .map((b) => ({
      code: b.code,
      account: b.account,
      debit: b.net > 0 ? b.net : null,
      credit: b.net < 0 ? -b.net : null,
    }));
  const t = {
    name: 'trial-balance',
    title: `Trial balance at ${dmy(asOf)}`,
    columns: [
      { key: 'code', header: 'Code', kind: 'text' as const, width: 8 },
      { key: 'account', header: 'Account', kind: 'text' as const, width: 36 },
      { key: 'debit', header: 'Debit', kind: 'money' as const, width: 16 },
      { key: 'credit', header: 'Credit', kind: 'money' as const, width: 16 },
    ],
    rows,
  };
  return { ...t, totals: totalsFor(t, 'Total', ['debit', 'credit']) };
}

/**
 * The general ledger for the month: each account's opening balance, every line in date order with a running balance,
 * and its closing balance. Debit balances are positive.
 */
export function generalLedgerTable(i: {
  opening: ReadonlyMap<string, number>;
  entries: readonly BookEntry[];
  from: string;
  to: string;
  supplierName?: (id: string) => string;
}): ReportTable {
  const codes = [
    ...new Set([...i.opening.keys(), ...i.entries.flatMap((e) => e.journal_lines.map((l) => l.account_code))]),
  ].sort();
  const sorted = [...i.entries].sort((a, b) => a.business_date.localeCompare(b.business_date) || a.id - b.id);
  const rows: Record<string, ReportCell>[] = [];
  for (const code of codes) {
    const open = i.opening.get(code) ?? 0;
    const lines = sorted.flatMap((e) => e.journal_lines.filter((l) => l.account_code === code).map((l) => ({ e, l })));
    if (!open && !lines.length) continue;
    let running = open;
    rows.push({
      account: `${code} ${accountName(code)}`,
      date: i.from,
      entry: null,
      type: 'Opening balance',
      narration: null,
      debit: null,
      credit: null,
      balance: open,
    });
    for (const { e, l } of lines) {
      running += l.debit_kobo - l.credit_kobo;
      rows.push({
        account: `${code} ${accountName(code)}`,
        date: e.business_date,
        entry: e.id,
        type: ENTRY_TYPE_NAMES[e.entry_type] ?? e.entry_type,
        narration: e.memo + (l.supplier_id && i.supplierName ? ` (${i.supplierName(l.supplier_id)})` : ''),
        debit: l.debit_kobo || null,
        credit: l.credit_kobo || null,
        balance: running,
      });
    }
    rows.push({
      account: `${code} ${accountName(code)}`,
      date: i.to,
      entry: null,
      type: 'Closing balance',
      narration: null,
      debit: null,
      credit: null,
      balance: running,
    });
  }
  return {
    name: 'general-ledger',
    title: `General ledger, ${dmy(i.from)} to ${dmy(i.to)}`,
    rows,
    columns: [
      { key: 'account', header: 'Account', kind: 'text', width: 32 },
      { key: 'date', header: 'Date', kind: 'date', width: 12 },
      { key: 'entry', header: 'Entry', kind: 'int', width: 8 },
      { key: 'type', header: 'Type', kind: 'text', width: 16 },
      { key: 'narration', header: 'Narration', kind: 'text', width: 44 },
      { key: 'debit', header: 'Debit', kind: 'money', width: 14 },
      { key: 'credit', header: 'Credit', kind: 'money', width: 14 },
      { key: 'balance', header: 'Balance (debit +)', kind: 'money', width: 16 },
    ],
  };
}

/** The day book: every entry of the month in order, one row per line. */
export function dayBookTable(
  entries: readonly BookEntry[],
  from: string,
  to: string,
  supplierName?: (id: string) => string,
): ReportTable {
  const rows = [...entries]
    .sort((a, b) => a.business_date.localeCompare(b.business_date) || a.id - b.id)
    .flatMap((e) =>
      e.journal_lines.map((l, n) => ({
        date: e.business_date,
        entry: e.id,
        type: n === 0 ? (ENTRY_TYPE_NAMES[e.entry_type] ?? e.entry_type) : null,
        narration: n === 0 ? e.memo : null,
        belongs: n === 0 && e.linked_business_date ? e.linked_business_date : null,
        account: `${l.account_code} ${accountName(l.account_code)}`,
        supplier: l.supplier_id && supplierName ? supplierName(l.supplier_id) : null,
        debit: l.debit_kobo || null,
        credit: l.credit_kobo || null,
      })),
    );
  const t = {
    name: 'day-book',
    title: `Day book, ${dmy(from)} to ${dmy(to)}`,
    rows,
    columns: [
      { key: 'date', header: 'Date', kind: 'date' as const, width: 12 },
      { key: 'entry', header: 'Entry', kind: 'int' as const, width: 8 },
      { key: 'type', header: 'Type', kind: 'text' as const, width: 16 },
      { key: 'narration', header: 'Narration', kind: 'text' as const, width: 40 },
      { key: 'belongs', header: 'Belongs to', kind: 'date' as const, width: 12 },
      { key: 'account', header: 'Account', kind: 'text' as const, width: 30 },
      { key: 'supplier', header: 'Supplier', kind: 'text' as const, width: 22 },
      { key: 'debit', header: 'Debit', kind: 'money' as const, width: 14 },
      { key: 'credit', header: 'Credit', kind: 'money' as const, width: 14 },
    ],
  };
  return { ...t, totals: totalsFor(t, 'Total', ['debit', 'credit']) };
}

/** One day's sales report counts, beside the books' figures. */
export interface ReportCounts {
  business_date: string;
  bills: number | null;
  covers: number | null;
}

/** The sales register: each sales day as the books have it, with the report's bills and covers. */
export function salesRegisterTable(
  entries: readonly BookEntry[],
  counts: readonly ReportCounts[],
  from: string,
  to: string,
): ReportTable {
  const byDay = new Map(counts.map((c) => [c.business_date, c]));
  const days = new Map<string, BookLine[]>();
  for (const e of entries.filter((x) => x.entry_type === 'sales')) {
    const day = e.linked_business_date ?? e.business_date;
    days.set(day, [...(days.get(day) ?? []), ...e.journal_lines]);
  }
  const rows = [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, ls]) => {
      const net = ledgerNetSales(ls),
        covers = byDay.get(day)?.covers ?? null;
      return {
        date: day,
        bills: byDay.get(day)?.bills ?? null,
        covers,
        discounts: debitNet(ls, is('4900')),
        net,
        service: serviceCharge(ls),
        cgst: creditNet(ls, is('2310')),
        sgst: creditNet(ls, is('2320')),
        vat: creditNet(ls, is('2330')) + creditNet(ls, is('2300')),
        cash: debitNet(ls, is('1000')),
        card: debitNet(ls, is('1010')),
        upi: debitNet(ls, is('1015')),
        transfer: debitNet(ls, is('1020')),
        platforms: debitNet(ls, is('1110', '1120', '1130')),
        credit: debitNet(ls, is('1100')),
        tips: creditNet(ls, is('2400')),
        per_cover: perCover(net, covers),
      };
    });
  const t = {
    name: 'sales-register',
    title: `Sales register, ${dmy(from)} to ${dmy(to)}`,
    rows,
    columns: [
      { key: 'date', header: 'Date', kind: 'date' as const, width: 12 },
      { key: 'bills', header: 'Bills', kind: 'int' as const, width: 8 },
      { key: 'covers', header: 'Covers', kind: 'int' as const, width: 8 },
      { key: 'discounts', header: 'Discounts', kind: 'money' as const, width: 13 },
      { key: 'net', header: 'Net sales', kind: 'money' as const, width: 14 },
      { key: 'service', header: 'Service charge', kind: 'money' as const, width: 14 },
      { key: 'cgst', header: 'CGST', kind: 'money' as const, width: 12 },
      { key: 'sgst', header: 'SGST', kind: 'money' as const, width: 12 },
      { key: 'vat', header: 'VAT (and tax before the split)', kind: 'money' as const, width: 14 },
      { key: 'cash', header: 'Cash', kind: 'money' as const, width: 13 },
      { key: 'card', header: 'Card', kind: 'money' as const, width: 13 },
      { key: 'upi', header: 'UPI', kind: 'money' as const, width: 13 },
      { key: 'transfer', header: 'Bank transfer', kind: 'money' as const, width: 13 },
      { key: 'platforms', header: 'Platforms', kind: 'money' as const, width: 13 },
      { key: 'credit', header: 'Guest credit', kind: 'money' as const, width: 13 },
      { key: 'tips', header: 'Tips', kind: 'money' as const, width: 11 },
      { key: 'per_cover', header: 'Per cover', kind: 'money' as const, width: 12 },
    ],
  };
  return {
    ...t,
    totals: {
      ...totalsFor(t, 'Total', [
        'bills',
        'covers',
        'discounts',
        'net',
        'service',
        'cgst',
        'sgst',
        'vat',
        'cash',
        'card',
        'upi',
        'transfer',
        'platforms',
        'credit',
        'tips',
      ]),
      per_cover: null,
    },
  };
}

/** A purchase bill for the register: the books' amount, and its GST when the accountant has typed it. */
export interface PurchaseBill {
  document_id: number;
  business_date: string;
  supplier: string;
  supplier_gstin: string | null;
  invoice_no: string | null;
  bill_date: string | null;
  mode: 'credit' | 'cash' | null;
  amount_kobo: number;
  gst: { taxable_kobo: number; cgst_kobo: number; sgst_kobo: number; igst_kobo: number; claimed: boolean } | null;
}

/** The purchase register: every posted bill of the month, its supplier's GSTIN and the GST on it. */
export function purchaseRegisterTable(bills: readonly PurchaseBill[], from: string, to: string): ReportTable {
  const rows = [...bills]
    .sort((a, b) => a.business_date.localeCompare(b.business_date) || a.document_id - b.document_id)
    .map((b) => ({
      date: b.business_date,
      supplier: b.supplier,
      gstin: b.supplier_gstin,
      invoice: b.invoice_no,
      bill_date: b.bill_date,
      mode: b.mode === 'cash' ? 'Cash' : 'Credit',
      amount: b.amount_kobo,
      taxable: b.gst?.taxable_kobo ?? null,
      cgst: b.gst?.cgst_kobo ?? null,
      sgst: b.gst?.sgst_kobo ?? null,
      igst: b.gst?.igst_kobo ?? null,
      claimed: b.gst ? (b.gst.claimed ? 'Claimed' : 'Not claimed') : 'Not typed',
    }));
  const t = {
    name: 'purchase-register',
    title: `Purchase register, ${dmy(from)} to ${dmy(to)}`,
    rows,
    columns: [
      { key: 'date', header: 'Date', kind: 'date' as const, width: 12 },
      { key: 'supplier', header: 'Supplier', kind: 'text' as const, width: 26 },
      { key: 'gstin', header: 'Supplier GSTIN', kind: 'text' as const, width: 18 },
      { key: 'invoice', header: 'Invoice', kind: 'text' as const, width: 14 },
      { key: 'bill_date', header: 'Bill date', kind: 'date' as const, width: 12 },
      { key: 'mode', header: 'Paid', kind: 'text' as const, width: 8 },
      { key: 'amount', header: 'Bill amount', kind: 'money' as const, width: 14 },
      { key: 'taxable', header: 'Taxable value', kind: 'money' as const, width: 14 },
      { key: 'cgst', header: 'CGST', kind: 'money' as const, width: 12 },
      { key: 'sgst', header: 'SGST', kind: 'money' as const, width: 12 },
      { key: 'igst', header: 'IGST', kind: 'money' as const, width: 12 },
      { key: 'claimed', header: 'Input credit', kind: 'text' as const, width: 12 },
    ],
  };
  return { ...t, totals: totalsFor(t, 'Total', ['amount', 'taxable', 'cgst', 'sgst', 'igst']) };
}

/** The month's profit and loss as a table, for the files. */
export function pnlTable(p: Pnl, from: string, to: string): ReportTable {
  return {
    name: 'profit-and-loss',
    title: `Profit and loss, ${dmy(from)} to ${dmy(to)}`,
    columns: [
      { key: 'line', header: 'Line', kind: 'text', width: 36 },
      { key: 'amount', header: 'Amount', kind: 'money', width: 16 },
    ],
    rows: [
      ...p.rows.map((r) => ({ line: `${r.indent ? '   ' : ''}${r.label}`, amount: r.amount })),
      { line: p.stockNote, amount: null },
    ],
  };
}

/** The GST summary as a table, for the files. */
export function gstTable(g: GstSummary, from: string, to: string): ReportTable {
  const row = (section: string, l: GstLine) => ({
    section,
    line: l.label,
    taxable: l.taxable ?? null,
    cgst: l.cgst,
    sgst: l.sgst,
    igst: l.igst,
    vat: l.vat ?? null,
  });
  return {
    name: 'gst-summary',
    title: `GST summary, ${dmy(from)} to ${dmy(to)} (draft for the accountant)`,
    columns: [
      { key: 'section', header: 'Return table', kind: 'text', width: 14 },
      { key: 'line', header: 'Line', kind: 'text', width: 48 },
      { key: 'taxable', header: 'Taxable value', kind: 'money', width: 15 },
      { key: 'cgst', header: 'CGST', kind: 'money', width: 13 },
      { key: 'sgst', header: 'SGST', kind: 'money', width: 13 },
      { key: 'igst', header: 'IGST', kind: 'money', width: 13 },
      { key: 'vat', header: 'VAT', kind: 'money', width: 13 },
    ],
    rows: [
      ...g.outward.map((l) => row('3.1', l)),
      ...(g.platformSales
        ? [
            {
              section: '3.1.1',
              line: 'Orders through the platforms, section 9(5)',
              taxable: g.platformSales,
              cgst: null,
              sgst: null,
              igst: null,
              vat: null,
            },
          ]
        : []),
      ...g.inputs.map((l) => row('4', l)),
      {
        section: '6.1',
        line: 'To pay in cash',
        taxable: null,
        cgst: g.payable.cgst,
        sgst: g.payable.sgst,
        igst: g.payable.igst,
        vat: null,
      },
      ...(g.carried.cgst || g.carried.sgst || g.carried.igst
        ? [
            {
              section: '',
              line: 'Input credit carried to next month',
              taxable: null,
              cgst: g.carried.cgst,
              sgst: g.carried.sgst,
              igst: g.carried.igst,
              vat: null,
            },
          ]
        : []),
      {
        section: '',
        line: 'TCS the platforms collected (claim in the cash ledger)',
        taxable: null,
        cgst: g.credits.tcs,
        sgst: null,
        igst: null,
        vat: null,
      },
      {
        section: '',
        line: 'TDS the platforms deducted (against income tax)',
        taxable: null,
        cgst: g.credits.tds,
        sgst: null,
        igst: null,
        vat: null,
      },
      ...g.notes.map((n) => ({ section: '', line: n, taxable: null, cgst: null, sgst: null, igst: null, vat: null })),
    ],
  };
}

// ---------------------------------------------------------------- the owner's morning summary

export interface DayDigest {
  outlet: string;
  date: string;
  /** null: no sales report for the day. */
  sales: {
    net: number;
    service: number;
    covers: number | null;
    cash: number;
    card: number;
    upi: number;
    transfer: number;
    platforms: number;
    credit: number;
  } | null;
  closed: boolean;
  cashDifference: number | null;
  voids: { count: number; waiting: number };
  purchases: number;
  costs: number;
  waiting: { approvals: number; bills: number; differences: number };
}

const dayLabel = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  );
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The morning summary in words: a title for the notification and the lines of its body, most important first. */
export function digestText(d: DayDigest): { title: string; lines: string[]; body: string } {
  const lines: string[] = [];
  if (!d.sales) lines.push(`No sales report for ${dayLabel(d.date)} yet.`);
  else {
    const per = perCover(d.sales.net, d.sales.covers);
    lines.push(
      `Net sales ${formatRupees(d.sales.net)}${d.sales.service ? `, service charge ${formatRupees(d.sales.service)}` : ''}` +
        `${d.sales.covers ? `, ${plural(d.sales.covers, 'cover')}${per !== null ? ` at ${formatRupees(per)} each` : ''}` : ''}.`,
    );
    const pays = (
      [
        ['cash', d.sales.cash],
        ['card', d.sales.card],
        ['UPI', d.sales.upi],
        ['bank transfer', d.sales.transfer],
        ['platforms', d.sales.platforms],
        ['guest credit', d.sales.credit],
      ] as const
    )
      .filter(([, k]) => k > 0)
      .map(([n, k]) => `${n} ${formatRupees(k)}`);
    if (pays.length) lines.push(`Paid by ${pays.join(', ')}.`);
  }
  if (!d.closed && d.sales) lines.push('The day isn’t closed.');
  if (d.cashDifference !== null)
    lines.push(
      d.cashDifference === 0
        ? 'The cash counter counted exactly.'
        : `The cash counter was ${formatRupees(Math.abs(d.cashDifference))} ${d.cashDifference < 0 ? 'short' : 'over'}.`,
    );
  if (d.voids.count)
    lines.push(
      `${plural(d.voids.count, 'void')}${d.voids.waiting ? `, ${d.voids.waiting} still waiting for a decision` : ''}.`,
    );
  if (d.purchases || d.costs)
    lines.push(
      [d.purchases ? `Purchases ${formatRupees(d.purchases)}` : '', d.costs ? `costs ${formatRupees(d.costs)}` : '']
        .filter(Boolean)
        .join(', ')
        .replace(/^c/, 'C') + '.',
    );
  const w = [
    d.waiting.approvals ? plural(d.waiting.approvals, 'approval') : '',
    d.waiting.bills ? plural(d.waiting.bills, 'bill problem') : '',
    d.waiting.differences ? plural(d.waiting.differences, 'unexplained difference') : '',
  ].filter(Boolean);
  if (w.length) lines.push(`Waiting: ${w.join(', ')}.`);
  const title = d.sales
    ? `${d.outlet}, ${dayLabel(d.date)}: ${formatRupees(d.sales.net)} net sales`
    : `${d.outlet}, ${dayLabel(d.date)}: no sales report`;
  return { title, lines, body: lines.join(' ') };
}
