import { ACCOUNTS, type AccountCode } from './accounts';
import { type BookLine, type ReportTable, accountName } from './reports';
import { ledgerNetSales, serviceCharge, splitGst } from './sales';

// Two statements for the government's work, read from the posted books like every other report: the GSTR-1 (the
// month's sales return, in its tables) and the balance sheet (what the business owns and owes on a day). Drafts for the
// accountant, who files: nothing here is sent anywhere.

const debitNet = (lines: readonly BookLine[], codes: readonly string[]) =>
  lines.filter((l) => codes.includes(l.account_code)).reduce((t, l) => t + l.debit_kobo - l.credit_kobo, 0);
const creditNet = (lines: readonly BookLine[], codes: readonly string[]) => -debitNet(lines, codes);
const dmy = (iso: string) => iso.split('-').reverse().join('/');

// ---------------------------------------------------------------- GSTR-1

/** GST state codes, the first two digits of a GSTIN: the place of supply is written "27-Maharashtra". */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};
export const placeOfSupply = (gstin: string | null | undefined) => {
  const code = gstin?.trim().slice(0, 2) ?? '';
  return GST_STATES[code] ? `${code}-${GST_STATES[code]}` : null;
};

/** The rates GST is charged at. A restaurant charges 5% (most) or 18% (in a hotel with a room tariff over ₹7,500). */
const RATES = [5, 12, 18, 28] as const;
/** The SAC for a restaurant's service: eating places, takeaway and delivery. */
export const RESTAURANT_SAC = '996331';
const PLATFORMS = [
  ['1110', 'Swiggy'],
  ['1120', 'Zomato'],
  ['1130', 'District'],
] as const;

/** The rate a day's tax was charged at, when it is plainly one of the GST rates (within half a percent). */
function rateOf(tax: number, base: number): number | null {
  if (base <= 0 || tax <= 0) return null;
  const raw = (tax * 100) / base;
  const near = RATES.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
  return Math.abs(near - raw) <= 0.5 ? near : null;
}

export interface Gstr1RateLine {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
}
export interface Gstr1 {
  gstin: string | null;
  placeOfSupply: string | null;
  from: string;
  to: string;
  /** Table 7: sales to guests (no GSTIN), within the state, by rate. */
  b2c: Gstr1RateLine[];
  /** Table 8: supplies outside GST, the liquor sold under the state's VAT. */
  nonGst: number;
  /** Table 12: the HSN (SAC) summary of the B2C sales, by rate. */
  hsn: (Gstr1RateLine & { sac: string; total: number })[];
  /** Table 13: the bills issued, by count; their serial numbers come from the POS. */
  documents: { bills: number; daysWithoutCount: number };
  /** Table 14: orders through the platforms, whose GST the platform pays under section 9(5). */
  platforms: { name: string; account: string; value: number; taxable: number }[];
  /** The GST inside the platform orders: the platform's to pay, so out of the restaurant's own. */
  platformTax: { cgst: number; sgst: number };
  notes: string[];
}

/**
 * The month's GSTR-1, from the sales days in the books. Each day's taxable value is its net sales and service charge;
 * its rate is the tax over that. On a day with liquor (VAT), the GST base is the GST over the rate, and the rest of the
 * day's sales are outside GST. Platform orders are in the day's sales at what the guest paid, tax included: their GST
 * is the platform's to pay, so they come out of table 7 into table 14 at their value before tax.
 */
export function gstr1(i: {
  /** The month's sales entries, each for the day it belongs to. */
  days: readonly { date: string; lines: readonly BookLine[] }[];
  /** The report's bill count for each day, when it gave one. */
  bills: readonly { date: string; bills: number | null }[];
  gstin: string | null;
  from: string;
  to: string;
}): Gstr1 {
  const days = i.days.map((d) => {
    const ls = d.lines;
    const base = ledgerNetSales(ls) + serviceCharge(ls);
    const cgst = creditNet(ls, ['2310']),
      sgst = creditNet(ls, ['2320']),
      vat = creditNet(ls, ['2330']);
    const unsplit = creditNet(ls, ['2300']);
    const split = unsplit ? splitGst(unsplit) : { cgst: 0, sgst: 0 };
    return { date: d.date, ls, base, vat, unsplit, cgst: cgst + split.cgst, sgst: sgst + split.sgst };
  });
  // The outlet's own rate: the one its plain days (no liquor) were charged at most often; 5% when there are none.
  const seen = new Map<number, number>();
  for (const d of days) {
    if (!d.vat) {
      const r = rateOf(d.cgst + d.sgst, d.base);
      if (r) seen.set(r, (seen.get(r) ?? 0) + 1);
    }
  }
  const usual = [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 5;

  const b2c = new Map<number, Gstr1RateLine>();
  const platforms = new Map<string, number>(PLATFORMS.map(([code]) => [code, 0]));
  const platformTaxable = new Map<string, number>(PLATFORMS.map(([code]) => [code, 0]));
  let nonGst = 0,
    unsure = 0;
  const platformTax = { cgst: 0, sgst: 0 };
  for (const d of days) {
    const gst = d.cgst + d.sgst;
    if (d.base <= 0 && gst === 0) continue;
    const rate = d.vat ? usual : (rateOf(gst, d.base) ?? (gst === 0 ? 0 : usual));
    if (!d.vat && gst !== 0 && rateOf(gst, d.base) === null) unsure++;
    const gstBase = d.vat ? (rate ? Math.round((gst * 100) / rate) : 0) : d.base;
    nonGst += Math.max(0, d.base - gstBase);
    let ownBase = gstBase,
      ownCgst = d.cgst,
      ownSgst = d.sgst;
    for (const [code] of PLATFORMS) {
      const paid = debitNet(d.ls, [code]);
      if (paid <= 0) continue;
      const taxable = Math.round((paid * 100) / (100 + rate));
      const t = splitGst(paid - taxable);
      platforms.set(code, platforms.get(code)! + paid);
      platformTaxable.set(code, platformTaxable.get(code)! + taxable);
      ownBase -= taxable;
      ownCgst -= t.cgst;
      ownSgst -= t.sgst;
      platformTax.cgst += t.cgst;
      platformTax.sgst += t.sgst;
    }
    const line = b2c.get(rate) ?? { rate, taxable: 0, cgst: 0, sgst: 0 };
    line.taxable += ownBase;
    line.cgst += ownCgst;
    line.sgst += ownSgst;
    b2c.set(rate, line);
  }
  const lines = [...b2c.values()].filter((l) => l.taxable || l.cgst || l.sgst).sort((a, b) => a.rate - b.rate);
  const counted = i.bills.filter((b) => b.bills !== null);
  const pos = placeOfSupply(i.gstin);

  const notes: string[] = [];
  if (!pos)
    notes.push(
      'No GSTIN on the outlet, so no place of supply: add it in Outlet settings. Every sale is taken as within the state.',
    );
  notes.push(
    'Every sale is to a guest without a GSTIN (B2C). A bill made out to a business with its GSTIN goes in table 4A instead: move it there by hand.',
  );
  if (nonGst)
    notes.push(
      'Liquor is under the state’s VAT, not GST: its sales are in table 8 as non-GST supplies, and the VAT is filed with the state.',
    );
  if ([...platforms.values()].some((v) => v))
    notes.push(
      'Platform orders are in table 14 at their value before tax: the platform pays their GST under section 9(5). Add each platform’s GSTIN in your state, from its payout statement.',
    );
  if (days.some((d) => d.unsplit))
    notes.push('Some days’ tax was posted before the CGST and SGST split: it is split evenly here.');
  if (unsure)
    notes.push(
      `${unsure} ${unsure === 1 ? 'day’s' : 'days’'} tax doesn’t match a GST rate plainly; those days are taken at ${usual}%. Check them in the sales register.`,
    );
  if (i.days.length > counted.length)
    notes.push(
      `${i.days.length - counted.length} ${i.days.length - counted.length === 1 ? 'day has' : 'days have'} no bill count from the POS, so table 13 is short by those days.`,
    );
  notes.push(
    'Bill serial numbers (from and to) for table 13 come from the POS: the books keep each day’s count, not the numbers.',
  );
  return {
    gstin: i.gstin,
    placeOfSupply: pos,
    from: i.from,
    to: i.to,
    b2c: lines,
    nonGst,
    hsn: lines.map((l) => ({ ...l, sac: RESTAURANT_SAC, total: l.taxable + l.cgst + l.sgst })),
    documents: {
      bills: counted.reduce((t, b) => t + (b.bills ?? 0), 0),
      daysWithoutCount: i.days.length - counted.length,
    },
    platformTax,
    platforms: PLATFORMS.filter(([code]) => platforms.get(code)).map(([code, name]) => ({
      name,
      account: code,
      value: platforms.get(code)!,
      taxable: platformTaxable.get(code)!,
    })),
    notes,
  };
}

/** The GSTR-1 as one table, a row per line of each return table, for the files. */
export function gstr1Table(g: Gstr1): ReportTable {
  const pos = g.placeOfSupply ?? '';
  const blank = { pos: null, rate: null, taxable: null, igst: null, cgst: null, sgst: null, cess: null, count: null };
  const rows = [
    ...g.b2c.map((l) => ({
      ...blank,
      table: '7',
      line: 'B2C (others): sales to guests, within the state',
      pos,
      rate: l.rate,
      taxable: l.taxable,
      igst: 0,
      cgst: l.cgst,
      sgst: l.sgst,
      cess: 0,
    })),
    ...(g.nonGst
      ? [
          {
            ...blank,
            table: '8',
            line: 'Non-GST supplies (liquor, under VAT), to guests within the state',
            taxable: g.nonGst,
          },
        ]
      : []),
    ...g.hsn.map((h) => ({
      ...blank,
      table: '12',
      line: `HSN summary, B2C: SAC ${h.sac}, restaurant service. UQC NA. Total value ${(h.total / 100).toFixed(2)}`,
      rate: h.rate,
      taxable: h.taxable,
      igst: 0,
      cgst: h.cgst,
      sgst: h.sgst,
      cess: 0,
    })),
    {
      ...blank,
      table: '13',
      line: 'Documents issued: invoices for outward supply (serial numbers from the POS)',
      count: g.documents.bills,
    },
    ...g.platforms.map((p) => ({
      ...blank,
      table: '14',
      line: `Through ${p.name}, which pays the GST under section 9(5) (add its GSTIN)`,
      pos,
      taxable: p.taxable,
    })),
    ...g.notes.map((n) => ({ ...blank, table: '', line: n })),
  ];
  return {
    name: 'gstr-1',
    title: `GSTR-1, ${dmy(g.from)} to ${dmy(g.to)}${g.gstin ? `, GSTIN ${g.gstin}` : ''} (draft for the accountant)`,
    columns: [
      { key: 'table', header: 'Table', kind: 'text', width: 7 },
      { key: 'line', header: 'Line', kind: 'text', width: 60 },
      { key: 'pos', header: 'Place of supply', kind: 'text', width: 18 },
      { key: 'rate', header: 'Rate %', kind: 'int', width: 8 },
      { key: 'taxable', header: 'Taxable value', kind: 'money', width: 15 },
      { key: 'igst', header: 'IGST', kind: 'money', width: 12 },
      { key: 'cgst', header: 'CGST', kind: 'money', width: 12 },
      { key: 'sgst', header: 'SGST', kind: 'money', width: 12 },
      { key: 'cess', header: 'Cess', kind: 'money', width: 10 },
      { key: 'count', header: 'Count', kind: 'int', width: 9 },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- the balance sheet

export interface AccountBalance {
  account_code: string;
  debit_kobo: number;
  credit_kobo: number;
}

/** India's financial year starts on 1 April: the one a day falls in. */
export const financialYearStart = (day: string) => {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return `${m >= 4 ? y : y - 1}-04-01`;
};

const kindOf = (code: string): 'asset' | 'liability' | 'equity' | 'pnl' => {
  const k = ACCOUNTS[code as AccountCode]?.kind;
  if (k === 'asset' || k === 'liability' || k === 'equity') return k;
  if (k) return 'pnl';
  return code.startsWith('1') ? 'asset' : code.startsWith('2') ? 'liability' : code.startsWith('3') ? 'equity' : 'pnl';
};
/** The profit in a set of balances: income less every cost, read from the profit and loss accounts. */
const profitIn = (balances: readonly AccountBalance[]) =>
  balances.filter((b) => kindOf(b.account_code) === 'pnl').reduce((t, b) => t + b.credit_kobo - b.debit_kobo, 0);

export interface BalanceSheet {
  asOf: string;
  yearFrom: string;
  assets: { code: string; name: string; amount: number }[];
  liabilities: { code: string; name: string; amount: number }[];
  equity: { code: string; name: string; amount: number }[];
  /** Profit of earlier years not yet moved to retained earnings, and this financial year's to the day. */
  earlierProfit: number;
  yearProfit: number;
  totals: { assets: number; liabilities: number; equity: number };
  /** Assets less liabilities and equity: 0 whenever the books balance. */
  difference: number;
}

/**
 * The balance sheet on a day: every asset (debit balances), every liability and the owner's equity (credit balances).
 * The books carry no year-end closing entry, so the profit and loss accounts still hold every year's profit: this
 * financial year's is shown as the year's profit, and anything from before it as profit not yet moved to retained
 * earnings. Assets always equal liabilities and equity when the books balance.
 */
export function balanceSheet(i: {
  closing: readonly AccountBalance[];
  beforeYear: readonly AccountBalance[];
  asOf: string;
}): BalanceSheet {
  const of = (kind: 'asset' | 'liability' | 'equity', sign: 1 | -1) =>
    i.closing
      .filter((b) => kindOf(b.account_code) === kind)
      .map((b) => ({
        code: b.account_code,
        name: accountName(b.account_code),
        amount: sign * (b.debit_kobo - b.credit_kobo),
      }))
      .filter((r) => r.amount !== 0)
      .sort((a, b) => a.code.localeCompare(b.code));
  const assets = of('asset', 1),
    liabilities = of('liability', -1),
    equity = of('equity', -1);
  const earlierProfit = profitIn(i.beforeYear);
  const yearProfit = profitIn(i.closing) - earlierProfit;
  const sum = (rs: { amount: number }[]) => rs.reduce((t, r) => t + r.amount, 0);
  const totals = {
    assets: sum(assets),
    liabilities: sum(liabilities),
    equity: sum(equity) + earlierProfit + yearProfit,
  };
  return {
    asOf: i.asOf,
    yearFrom: financialYearStart(i.asOf),
    assets,
    liabilities,
    equity,
    earlierProfit,
    yearProfit,
    totals,
    difference: totals.assets - totals.liabilities - totals.equity,
  };
}

/**
 * Where each account sits on a balance sheet in the Schedule III layout an Indian accountant files in. An account the
 * list doesn't name falls into "Other current assets" or "Other current liabilities" by its kind.
 */
const ASSET_GROUPS: readonly { label: string; codes: readonly string[] }[] = [
  { label: 'Inventories', codes: ['1200'] },
  { label: 'Trade receivables', codes: ['1100', '1110', '1120', '1130'] },
  { label: 'Cash and cash equivalents', codes: ['1000', '1010', '1015', '1020'] },
  { label: 'Short-term loans and advances', codes: ['1400'] },
  { label: 'Balances with tax authorities', codes: ['1300', '1310', '1320'] },
];
const LIABILITY_GROUPS: readonly { label: string; codes: readonly string[] }[] = [
  { label: 'Trade payables', codes: ['2000'] },
  { label: 'Duties and taxes', codes: ['2100', '2300', '2310', '2320', '2330'] },
  { label: 'Other current liabilities', codes: ['2200', '2210', '2400'] },
];

/** Lines of one side, in their groups: each group a heading, its ledgers, and its total. */
function grouped(
  lines: readonly { code: string; name: string; amount: number }[],
  groups: readonly { label: string; codes: readonly string[] }[],
  other: string,
) {
  const named = new Set(groups.flatMap((g) => g.codes));
  const all = [
    ...groups.map((g) => ({ label: g.label, lines: lines.filter((l) => g.codes.includes(l.code)) })),
    { label: other, lines: lines.filter((l) => !named.has(l.code)) },
  ];
  return all
    .filter((g) => g.lines.length)
    .flatMap((g) => [
      { section: null, line: g.label, ledger: null, amount: g.lines.reduce((t, l) => t + l.amount, 0) },
      ...g.lines.map((l) => ({ section: null, line: null, ledger: l.name, detail: l.amount, amount: null })),
    ]);
}

/**
 * The balance sheet as a table, for the files: in the Schedule III order (equity and liabilities, then assets), each
 * group with its total on its own line and the ledgers that make it up beneath, by name, in a column of their own.
 */
export function balanceSheetTable(s: BalanceSheet): ReportTable {
  const part = (section: string) => ({ section, line: null, ledger: null, amount: null });
  const total = (line: string, amount: number) => ({ section: null, line, ledger: null, amount });
  const capital = s.equity.filter((e) => e.code === '3000');
  const reserves = [
    ...s.equity.filter((e) => e.code !== '3000'),
    ...(s.earlierProfit
      ? [{ code: '', name: 'Profit of earlier years, not yet moved to retained earnings', amount: s.earlierProfit }]
      : []),
    { code: '', name: `Profit this financial year, from ${dmy(s.yearFrom)}`, amount: s.yearProfit },
  ];
  const sum = (rs: { amount: number }[]) => rs.reduce((t, r) => t + r.amount, 0);
  const rows = [
    part('Equity and liabilities'),
    part('Owner’s funds'),
    ...(capital.length ? [{ section: null, line: 'Capital', ledger: null, amount: sum(capital) }] : []),
    { section: null, line: 'Reserves and surplus', ledger: null, amount: sum(reserves) },
    ...reserves.map((r) => ({ section: null, line: null, ledger: r.name, detail: r.amount, amount: null })),
    total('Total owner’s funds', s.totals.equity),
    part('Current liabilities'),
    ...grouped(s.liabilities, LIABILITY_GROUPS, 'Other current liabilities'),
    total('Total liabilities', s.totals.liabilities),
    total('Total liabilities and equity', s.totals.liabilities + s.totals.equity),
    part('Assets'),
    part('Current assets'),
    ...grouped(s.assets, ASSET_GROUPS, 'Other current assets'),
    total('Total assets', s.totals.assets),
    ...(s.difference ? [total('Out of balance by (the books don’t balance: tell support)', s.difference)] : []),
  ];
  return {
    name: 'balance-sheet',
    title: `Balance sheet as at ${dmy(s.asOf)} (draft for the accountant)`,
    columns: [
      { key: 'section', header: 'Section', kind: 'text', width: 24 },
      { key: 'line', header: 'Particulars', kind: 'text', width: 34 },
      { key: 'ledger', header: 'Ledger', kind: 'text', width: 52 },
      // The ledgers' amounts stand apart from the groups' and the totals', so neither column counts anything twice.
      { key: 'detail', header: 'Ledger amount', kind: 'money', width: 16 },
      { key: 'amount', header: 'Amount', kind: 'money', width: 16 },
    ],
    rows,
  };
}
