import ExcelJS from 'exceljs';
import { FLOW_LABEL, HEAD_NAMES, type ReportTable } from '@kanjo/core';
import { PRODUCT_NAME } from '@/lib/brand';
import type { Insights, TransactionRow, supplierReport, TrialBalance } from '../insights';

// The owner's exports as Excel. Every amount is a real number in rupees with a ₹ format, so it adds up in a spreadsheet;
// dates are real dates. Each sheet opens with who, where and when, then one table with a frozen header and filters.

/** `business` is the business's name for the footer; the outlet's name stands in when it is not given. */
// Optional: the route passes `Viewer.business?.name`, which may be missing, and the report tests leave it out.
export interface ReportMeta {
  business?: string;
  outlet: string;
  from: string;
  to: string;
  by: string;
  at: Date;
}

// Plain thousands grouping: Excel's number formats cannot express lakh grouping with a single pattern, and "#,##,##0"
// is read as "#,##0". The cells hold real numbers, so a reader's own Indian-locale Excel shows them with its grouping.
const MONEY = '"₹"#,##0.00;[Red]-"₹"#,##0.00';
const rupees = (kobo: number) => Math.round(kobo) / 100;
const asDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const human = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    asDate(iso),
  );
const stamp = (d: Date) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(d);

type Col = { header: string; key: string; width: number; money?: boolean; date?: boolean };

function sheet(
  wb: ExcelJS.Workbook,
  name: string,
  title: string,
  meta: ReportMeta,
  cols: Col[],
  rows: Record<string, unknown>[],
  total?: Record<string, unknown>,
  periodLine?: string,
) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 5 }] });
  ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `${meta.outlet}. ${periodLine ?? `${human(meta.from)} to ${human(meta.to)}`}.`;
  ws.getCell('A3').value = `From ${PRODUCT_NAME}, ${stamp(meta.at)} IST, for ${meta.by}. Amounts in rupees.`;
  ws.getCell('A3').font = { color: { argb: 'FF5F6168' }, size: 10 };
  const head = ws.getRow(5);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { horizontal: c.money ? 'right' : 'left' };
  });
  rows.forEach((r) =>
    ws.addRow(
      Object.fromEntries(
        cols.map((c) => [c.key, c.date && typeof r[c.key] === 'string' ? asDate(r[c.key] as string) : r[c.key]]),
      ),
    ),
  );
  if (total) {
    const t = ws.addRow(total);
    t.font = { bold: true };
    cols.forEach((c, i) => {
      if (c.money) t.getCell(i + 1).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
    });
  }
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    if (c.money) col.numFmt = MONEY;
    if (c.date) col.numFmt = 'dd mmm yyyy';
  });
  if (rows.length) ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + rows.length, column: cols.length } };
  return ws;
}

const book = (meta: ReportMeta) => {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${PRODUCT_NAME} for ${meta.by}`;
  wb.created = meta.at;
  return wb;
};
const done = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());

export async function summaryXlsx(meta: ReportMeta, d: Insights) {
  const wb = book(meta);
  const t = d.totals;
  const lines: [string, number | null][] = [
    ['Net sales (after discounts, before taxes and service charge)', t.netSales],
    ['Service charge', t.serviceCharge],
    ['Purchases and cost of sales', -t.costOfSales],
    ...Object.entries(t.heads)
      .filter(([, n]) => n !== 0)
      .map(([code, n]) => [`  ${headName(code)}`, -n] as [string, number]),
    ['Operating costs', -t.operating],
    [t.profit < 0 ? 'Loss' : 'Profit', t.profit],
  ];
  const s = sheet(
    wb,
    'Summary',
    'Summary',
    meta,
    [
      { header: 'Line', key: 'line', width: 58 },
      { header: 'This period', key: 'now', width: 18, money: true },
      { header: 'The period before', key: 'before', width: 18, money: true },
    ],
    lines.map(([line, n]) => ({ line, now: n === null ? null : rupees(n), before: beforeOf(line, d) })),
  );
  s.addRow({});
  const extra: [string, string | number | null][] = [
    ['Purchases to sales', t.purchaseToSalesBp === null ? null : t.purchaseToSalesBp / 10000],
    ['Covers', t.covers],
    ['Spend per cover', t.avgSpend === null ? null : rupees(t.avgSpend)],
    ['Cash and bank at the start', rupees(d.opening.cash + d.opening.bank)],
    ['Cash and bank at the end', rupees(d.closing.cash + d.closing.bank)],
    ['Due to suppliers in the next 14 days', rupees(d.dueTotal)],
  ];
  for (const [line, v] of extra) {
    const r = s.addRow({ line, now: v });
    if (line === 'Purchases to sales') r.getCell(2).numFmt = '0.0%';
    if (line === 'Covers') r.getCell(2).numFmt = '#,##0';
  }
  s.getRow(5 + lines.length).font = { bold: true };

  sheet(
    wb,
    'By period',
    'By period',
    meta,
    [
      { header: 'Period', key: 'label', width: 22 },
      { header: 'Net sales', key: 'netSales', width: 16, money: true },
      { header: 'Purchases', key: 'cos', width: 16, money: true },
      { header: 'Costs', key: 'operating', width: 16, money: true },
      { header: 'Profit', key: 'profit', width: 16, money: true },
      { header: 'Covers', key: 'covers', width: 10 },
      { header: 'Spend per cover', key: 'avg', width: 16, money: true },
    ],
    d.growth.map((g) => ({
      label: g.label,
      netSales: rupees(g.netSales),
      cos: rupees(g.costOfSales),
      operating: rupees(g.operating),
      profit: rupees(g.profit),
      covers: g.covers,
      avg: g.avgSpend === null ? null : rupees(g.avgSpend),
    })),
    {
      label: 'Total',
      netSales: rupees(t.netSales),
      cos: rupees(t.costOfSales),
      operating: rupees(t.operating),
      profit: rupees(t.profit),
      covers: t.covers,
      avg: t.avgSpend === null ? null : rupees(t.avgSpend),
    },
  );

  const flowCols: Col[] = [
    { header: 'Period', key: 'label', width: 22 },
    { header: FLOW_LABEL.sales, key: 'sales', width: 18, money: true },
    { header: FLOW_LABEL.cards, key: 'cards', width: 16, money: true },
    { header: FLOW_LABEL.otherIn, key: 'otherIn', width: 16, money: true },
    { header: FLOW_LABEL.suppliers, key: 'suppliers', width: 14, money: true },
    { header: FLOW_LABEL.costs, key: 'costs', width: 14, money: true },
    { header: FLOW_LABEL.otherOut, key: 'otherOut', width: 16, money: true },
    { header: 'Net', key: 'net', width: 16, money: true },
    { header: 'Bank at the end', key: 'bank', width: 16, money: true },
    { header: 'Cash at the end', key: 'cash', width: 16, money: true },
  ];
  const sum = (f: (x: Insights['flow'][number]) => number) => rupees(d.flow.reduce((s, x) => s + f(x), 0));
  sheet(
    wb,
    'Cash flow',
    'Cash flow',
    meta,
    flowCols,
    d.flow.map((f) => ({
      label: f.label,
      sales: rupees(f.in.sales),
      cards: rupees(f.in.cards),
      otherIn: rupees(f.in.otherIn),
      suppliers: -rupees(f.out.suppliers),
      costs: -rupees(f.out.costs),
      otherOut: -rupees(f.out.otherOut),
      net: rupees(f.net),
      bank: rupees(f.bank),
      cash: rupees(f.cash),
    })),
    {
      label: 'Total',
      sales: sum((f) => f.in.sales),
      cards: sum((f) => f.in.cards),
      otherIn: sum((f) => f.in.otherIn),
      suppliers: -sum((f) => f.out.suppliers),
      costs: -sum((f) => f.out.costs),
      otherOut: -sum((f) => f.out.otherOut),
      net: sum((f) => f.net),
    },
  );
  return done(wb);
}

const headName = (code: string) => HEAD_NAMES[code] ?? code;
function beforeOf(line: string, d: Insights): number | null {
  const b = d.before;
  if (line.startsWith('Net sales')) return rupees(b.netSales);
  if (line === 'Service charge') return rupees(b.serviceCharge);
  if (line.startsWith('Purchases')) return -rupees(b.costOfSales);
  if (line === 'Operating costs') return -rupees(b.operating);
  if (line === 'Profit' || line === 'Loss') return rupees(b.profit);
  const code = Object.entries(HEAD_NAMES).find(([, n]) => line.trim() === n)?.[0];
  return code ? -rupees(b.heads[code] ?? 0) : null;
}

export async function transactionsXlsx(meta: ReportMeta, rows: TransactionRow[]) {
  const wb = book(meta);
  sheet(
    wb,
    'Transactions',
    'Every transaction',
    meta,
    [
      { header: 'Day', key: 'day', width: 13, date: true },
      { header: 'Entry', key: 'entryId', width: 8 },
      { header: 'Type', key: 'type', width: 18 },
      { header: 'What', key: 'memo', width: 40 },
      { header: 'Account', key: 'account', width: 9 },
      { header: 'Account name', key: 'accountName', width: 26 },
      { header: 'Supplier', key: 'supplier', width: 22 },
      { header: 'Debit', key: 'debit', width: 15, money: true },
      { header: 'Credit', key: 'credit', width: 15, money: true },
      { header: 'Posted by', key: 'postedBy', width: 16 },
      { header: 'Posted at (IST)', key: 'postedAt', width: 18 },
      { header: 'Note', key: 'note', width: 24 },
    ],
    rows.map((r) => ({
      ...r,
      debit: r.debit ? rupees(r.debit) : null,
      credit: r.credit ? rupees(r.credit) : null,
      postedAt: stamp(new Date(r.postedAt)),
    })),
    {
      day: 'Total',
      debit: rupees(rows.reduce((t, r) => t + r.debit, 0)),
      credit: rupees(rows.reduce((t, r) => t + r.credit, 0)),
    },
  );
  return done(wb);
}

export async function suppliersXlsx(meta: ReportMeta, s: Awaited<ReturnType<typeof supplierReport>>) {
  const wb = book(meta);
  sheet(
    wb,
    'Owed now',
    'What each supplier is owed',
    meta,
    [
      { header: 'Supplier', key: 'name', width: 30 },
      { header: 'Owed', key: 'owed', width: 18, money: true },
    ],
    s.balances.map((b) => ({ name: b.name, owed: rupees(b.owed_kobo) })),
    { name: 'Total', owed: rupees(s.balances.reduce((t, b) => t + b.owed_kobo, 0)) },
    'Balances today',
  );
  sheet(
    wb,
    'Open bills',
    'Open bills and when they are due',
    meta,
    [
      { header: 'Supplier', key: 'supplier', width: 26 },
      { header: 'Invoice', key: 'invoice', width: 16 },
      { header: 'Received', key: 'received', width: 13, date: true },
      { header: 'Due', key: 'due', width: 13, date: true },
      { header: 'Bill', key: 'amount', width: 15, money: true },
      { header: 'Paid', key: 'paid', width: 15, money: true },
      { header: 'Still owed', key: 'owed', width: 15, money: true },
    ],
    s.open.map((d) => ({
      supplier: d.supplierName,
      invoice: d.invoice_no ?? '',
      received: d.business_date,
      due: d.due_date ?? '',
      amount: rupees(d.amount_kobo),
      paid: rupees(d.paid_kobo),
      owed: rupees(d.outstanding),
    })),
    { supplier: 'Total', owed: rupees(s.open.reduce((t, d) => t + d.outstanding, 0)) },
    'Open today',
  );
  sheet(
    wb,
    'Paid',
    'What was paid',
    meta,
    [
      { header: 'Day', key: 'day', width: 13, date: true },
      { header: 'Supplier', key: 'supplier', width: 26 },
      { header: 'For', key: 'invoice', width: 16 },
      { header: 'How', key: 'method', width: 12 },
      { header: 'Amount', key: 'amount', width: 16, money: true },
    ],
    s.paid.map((p) => ({
      day: p.business_date,
      supplier: p.supplier,
      invoice: p.advance ? 'Advance' : (p.invoice_no ?? ''),
      method: p.method === 'cash' ? 'Cash' : p.method === 'bank' ? 'Bank' : '',
      amount: rupees(p.amount_kobo),
    })),
    { day: 'Total', amount: rupees(s.paid.reduce((t, p) => t + p.amount_kobo, 0)) },
  );
  return done(wb);
}

export async function trialXlsx(meta: ReportMeta, tb: TrialBalance) {
  const wb = book(meta);
  sheet(
    wb,
    'Trial balance',
    'Trial balance',
    meta,
    [
      { header: 'Account', key: 'code', width: 10 },
      { header: 'Name', key: 'name', width: 32 },
      { header: 'Debit', key: 'debit', width: 18, money: true },
      { header: 'Credit', key: 'credit', width: 18, money: true },
    ],
    tb.lines.map((l) => ({
      code: l.code,
      name: l.name,
      debit: l.debit ? rupees(l.debit) : null,
      credit: l.credit ? rupees(l.credit) : null,
    })),
    { code: 'Totals', debit: rupees(tb.debits), credit: rupees(tb.credits) },
    `At the end of ${human(meta.to)}`,
  );
  return done(wb);
}

/** The accountant's month reports (registers, ledgers, the GST summary): one sheet per table, money as rupees. */
export async function tablesXlsx(meta: ReportMeta, tables: ReportTable[]) {
  const wb = book(meta);
  for (const t of tables) {
    const cols: Col[] = t.columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width ?? 14,
      money: c.kind === 'money',
      date: c.kind === 'date',
    }));
    const money = new Set(t.columns.filter((c) => c.kind === 'money').map((c) => c.key));
    const rupeesRow = (r: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k, money.has(k) && typeof v === 'number' ? rupees(v) : v]));
    const name = (t.name.charAt(0).toUpperCase() + t.name.slice(1).replace(/-/g, ' ')).slice(0, 31);
    sheet(wb, name, t.title, meta, cols, t.rows.map(rupeesRow), t.totals ? rupeesRow(t.totals) : undefined);
  }
  return done(wb);
}
