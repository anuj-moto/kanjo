import {
  addDays,
  balanceSheet,
  balanceSheetTable,
  billInputGst,
  financialYearStart,
  gstr1,
  gstr1Table,
  dayBookTable,
  generalLedgerTable,
  gstSummary,
  gstTable,
  kobo,
  monthPnl,
  parseRupees,
  pnlTable,
  purchaseRegisterTable,
  salesRegisterTable,
  stockCount,
  tableCsv,
  tallyXml,
  trialBalanceTable,
  type BillGst,
  type BookEntry,
  type PurchaseBill,
  type ReportTable,
  type StockState,
} from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, rpcAll, select, selectAll } from './db';

// The month's reports, read from the books: the profit adjusted for the stock on hand, the GST summary, the registers
// the accountant asks for and the Tally file. And what feeds them: the stock count, each bill's GST, whether the outlet
// claims input credit, and the ledger names in Tally.

type Who = { personId: string; outletId: string };
export type ActResult = { ok: true; note?: string } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
const wire = (e: {
  memo: string;
  ruleVersion: string;
  lines: { account: string; debit: number; credit: number }[];
}) => ({
  memo: e.memo,
  rule_version: e.ruleVersion,
  lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })),
});

/** The month's first and last days. */
export const monthDays = (month: string) => {
  const from = `${month.slice(0, 7)}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return { from, to: addDays(d.toISOString().slice(0, 10), -1) };
};

const ENTRY_SELECT =
  'id,business_date,entry_type,memo,linked_business_date,journal_lines(account_code,supplier_id,debit_kobo,credit_kobo)';
export const monthEntries = (outletId: string, from: string, to: string) =>
  selectAll<BookEntry>(
    'service',
    `journal_entries?select=${ENTRY_SELECT}&outlet_id=eq.${outletId}&business_date=gte.${from}&business_date=lte.${to}&order=id&journal_lines.order=id`,
  );

export interface Balance {
  account_code: string;
  debit_kobo: number;
  credit_kobo: number;
}
export const balancesThrough = (outletId: string, through: string) =>
  rpcAll<Balance>('service', 'account_balances', { p_outlet: outletId, p_through: through });

export interface StockCountRow {
  id: number;
  counted: boolean;
  value_kobo: number | null;
  book_kobo: number;
  note: string | null;
  counted_by: string;
  counted_at: string;
  entry_id: number | null;
}
export async function stockCounts(outletId: string, month: string) {
  return select<StockCountRow>(
    'service',
    `stock_counts?select=id,counted,value_kobo,book_kobo,note,counted_by,counted_at,entry_id&outlet_id=eq.${outletId}&month=eq.${month}&order=id.desc`,
  );
}
const stockState = (c: StockCountRow | undefined): StockState =>
  !c ? null : c.counted ? { counted: true, value: c.value_kobo ?? 0 } : { counted: false, note: c.note ?? '' };

interface BillRow {
  id: number;
  business_date: string;
  invoice_no: string | null;
  bill_date: string | null;
  mode: 'credit' | 'cash' | null;
  amount_kobo: number;
  supplier_id: string | null;
  printed_supplier: string | null;
  suppliers: { name: string } | null;
  bill_gst: GstRow | GstRow[] | null;
}
interface GstRow {
  supplier_gstin: string | null;
  taxable_kobo: number;
  cgst_kobo: number;
  sgst_kobo: number;
  igst_kobo: number;
  claimed: boolean;
}

/** The month's posted purchase bills that weren't reversed, each with its GST once typed. */
export async function monthBills(outletId: string, from: string, to: string): Promise<PurchaseBill[]> {
  const [bills, reversed] = await Promise.all([
    selectAll<BillRow>(
      'service',
      `documents?select=id,business_date,invoice_no,bill_date,mode,amount_kobo,supplier_id,printed_supplier,suppliers(name),bill_gst(supplier_gstin,taxable_kobo,cgst_kobo,sgst_kobo,igst_kobo,claimed)` +
        `&outlet_id=eq.${outletId}&doc_type=eq.bill&status=eq.posted&business_date=gte.${from}&business_date=lte.${to}&order=id`,
    ),
    select<{ reverses_document_id: number }>(
      'service',
      `documents?select=reverses_document_id&outlet_id=eq.${outletId}&status=eq.posted&reverses_document_id=not.is.null`,
    ),
  ]);
  const gone = new Set(reversed.map((r) => r.reverses_document_id));
  return bills
    .filter((b) => !gone.has(b.id))
    .map((b) => {
      const g = Array.isArray(b.bill_gst) ? (b.bill_gst[0] ?? null) : b.bill_gst;
      return {
        document_id: b.id,
        business_date: b.business_date,
        supplier: b.suppliers?.name ?? b.printed_supplier ?? 'Supplier',
        supplier_gstin: g?.supplier_gstin ?? null,
        invoice_no: b.invoice_no,
        bill_date: b.bill_date,
        mode: b.mode,
        amount_kobo: b.amount_kobo,
        gst: g
          ? {
              taxable_kobo: g.taxable_kobo,
              cgst_kobo: g.cgst_kobo,
              sgst_kobo: g.sgst_kobo,
              igst_kobo: g.igst_kobo,
              claimed: g.claimed,
            }
          : null,
      };
    });
}

const billGst = (bills: PurchaseBill[]): BillGst[] =>
  bills
    .filter((b) => b.gst)
    .map((b) => ({
      document_id: b.document_id,
      business_date: b.business_date,
      supplier: b.supplier,
      supplier_gstin: b.supplier_gstin,
      invoice_no: b.invoice_no,
      bill_kobo: b.amount_kobo,
      ...b.gst!,
    }));

const platformSales = (entries: BookEntry[]) =>
  entries
    .filter((e) => e.entry_type === 'sales')
    .flatMap((e) => e.journal_lines)
    .filter((l) => ['1110', '1120', '1130'].includes(l.account_code))
    .reduce((t, l) => t + l.debit_kobo - l.credit_kobo, 0);

export interface OutletBooks {
  name: string;
  gst_input_credit: boolean;
  tally_company: string | null;
  tax_id: string | null;
}
export const outletBooks = async (outletId: string) =>
  (
    await select<OutletBooks>('service', `outlets?select=name,gst_input_credit,tally_company,tax_id&id=eq.${outletId}`)
  )[0]!;

/** The month's profit and its GST, with what they rest on: the stock count and the bills. */
export async function monthReports(outletId: string, month: string) {
  const { from, to } = monthDays(month);
  const [entries, counts, bills, outlet] = await Promise.all([
    monthEntries(outletId, from, to),
    stockCounts(outletId, from),
    monthBills(outletId, from, to),
    outletBooks(outletId),
  ]);
  const lines = entries.flatMap((e) => e.journal_lines);
  const stock = stockState(counts[0]);
  const r1 = await monthGstr1(outletId, from, to, outlet.tax_id);
  const platform = { taxable: r1.platforms.reduce((t, p) => t + p.taxable, 0), ...r1.platformTax };
  return {
    from,
    to,
    outlet,
    counts,
    bills,
    pnl: monthPnl(lines, stock),
    gst: gstSummary({
      entries,
      claims: outlet.gst_input_credit,
      bills: billGst(bills),
      platformSales: platformSales(entries),
      platform,
    }),
    /** Inventory in the books at the month's end, before any count still to come. */
    stockBook: await rpc<number>('service', 'account_balance', {
      p_outlet: outletId,
      p_account: '1200',
      p_through: to,
      p_supplier: null,
    }),
  };
}

// ---------------------------------------------------------------- the files

export const REPORTS = {
  pnl: 'Profit and loss',
  gst: 'GST summary',
  gstr1: 'GSTR-1',
  bs: 'Balance sheet',
  tb: 'Trial balance',
  gl: 'General ledger',
  daybook: 'Day book',
  sales: 'Sales register',
  purchases: 'Purchase register',
  tally: 'Tally vouchers',
} as const;
export type ReportKey = keyof typeof REPORTS;

/** The month's sales entries, each for the day it belongs to (a late one, posted after its lock, is linked back), with
 *  each day's report counts. */
async function salesDays(outletId: string, from: string, to: string) {
  const [entries, counts] = await Promise.all([
    monthEntries(outletId, from, addDays(to, 31)),
    select<{ business_date: string; pos_reports: { bills: number | null; covers: number | null } | null }>(
      'service',
      `day_closes?select=business_date,pos_reports(bills,covers)&outlet_id=eq.${outletId}&business_date=gte.${from}&business_date=lte.${to}`,
    ),
  ]);
  const mine = entries.filter(
    (e) =>
      e.entry_type === 'sales' &&
      (e.linked_business_date ?? e.business_date) >= from &&
      (e.linked_business_date ?? e.business_date) <= to,
  );
  return { mine, counts };
}

/** The month's GSTR-1, from its sales days (the GST summary takes its platform orders from it, so the two agree). */
async function monthGstr1(outletId: string, from: string, to: string, gstin: string | null) {
  const { mine, counts } = await salesDays(outletId, from, to);
  const byDay = new Map<string, BookEntry['journal_lines']>();
  for (const e of mine) {
    const d = e.linked_business_date ?? e.business_date;
    byDay.set(d, [...(byDay.get(d) ?? []), ...e.journal_lines]);
  }
  const bills = new Map(counts.map((c) => [c.business_date, c.pos_reports?.bills ?? null]));
  return gstr1({
    from,
    to,
    gstin,
    days: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, lines]) => ({ date, lines })),
    bills: [...byDay.keys()].map((date) => ({ date, bills: bills.get(date) ?? null })),
  });
}

/** The GSTR-1 draft for any period (a return is filed by month, or by quarter under QRMP). */
export const gstr1For = async (outletId: string, from: string, to: string) =>
  gstr1Table(await monthGstr1(outletId, from, to, (await outletBooks(outletId)).tax_id));

/** The balance sheet at the end of a day, with this financial year's profit apart from earlier years'. */
export async function balanceSheetAt(outletId: string, asOf: string) {
  const [closing, beforeYear] = await Promise.all([
    balancesThrough(outletId, asOf),
    balancesThrough(outletId, addDays(financialYearStart(asOf), -1)),
  ]);
  return balanceSheetTable(balanceSheet({ closing, beforeYear, asOf }));
}

/** One report of the month as a table (everything but Tally, which is its own file). */
export async function reportTable(
  outletId: string,
  month: string,
  report: Exclude<ReportKey, 'tally'>,
): Promise<ReportTable> {
  const { from, to } = monthDays(month);
  const supplierNames = async () =>
    new Map(
      (await select<{ id: string; name: string }>('service', `suppliers?select=id,name&outlet_id=eq.${outletId}`)).map(
        (s) => [s.id, s.name],
      ),
    );
  switch (report) {
    case 'pnl': {
      const r = await monthReports(outletId, month);
      return pnlTable(r.pnl, from, to);
    }
    case 'gst': {
      const r = await monthReports(outletId, month);
      return gstTable(r.gst, from, to);
    }
    case 'tb':
      return trialBalanceTable(await balancesThrough(outletId, to), to);
    case 'gl': {
      const [entries, opening, names] = await Promise.all([
        monthEntries(outletId, from, to),
        balancesThrough(outletId, addDays(from, -1)),
        supplierNames(),
      ]);
      return generalLedgerTable({
        opening: new Map(opening.map((b) => [b.account_code, b.debit_kobo - b.credit_kobo])),
        entries,
        from,
        to,
        supplierName: (id) => names.get(id) ?? 'Supplier',
      });
    }
    case 'daybook': {
      const [entries, names] = await Promise.all([monthEntries(outletId, from, to), supplierNames()]);
      return dayBookTable(entries, from, to, (id) => names.get(id) ?? 'Supplier');
    }
    case 'sales': {
      const { mine, counts } = await salesDays(outletId, from, to);
      return salesRegisterTable(
        mine,
        counts.map((c) => ({
          business_date: c.business_date,
          bills: c.pos_reports?.bills ?? null,
          covers: c.pos_reports?.covers ?? null,
        })),
        from,
        to,
      );
    }
    case 'gstr1':
      return gstr1For(outletId, from, to);
    case 'bs': {
      // As at the month's last day, or today while the month is still running: never a day still to come.
      const now = today();
      return balanceSheetAt(outletId, to < now ? to : now);
    }
    case 'purchases':
      return purchaseRegisterTable(await monthBills(outletId, from, to), from, to);
  }
}

/** The month's entries as a Tally import file, with the ledger names the accountant set. */
export async function tallyFile(outletId: string, month: string): Promise<string> {
  const { from, to } = monthDays(month);
  const [entries, names, suppliers, outlet] = await Promise.all([
    monthEntries(outletId, from, to),
    tallyNames(outletId),
    select<{ id: string; name: string }>('service', `suppliers?select=id,name&outlet_id=eq.${outletId}`),
    outletBooks(outletId),
  ]);
  const sup = new Map(suppliers.map((s) => [s.id, s.name]));
  return tallyXml({
    company: outlet.tally_company,
    entries,
    names: { ledger: (c) => names.get(c), supplier: (id) => sup.get(id) },
  });
}

export const tallyNames = async (outletId: string) =>
  new Map(
    (
      await select<{ account_code: string; ledger_name: string }>(
        'service',
        `tally_ledgers?select=account_code,ledger_name&outlet_id=eq.${outletId}`,
      )
    ).map((r) => [r.account_code, r.ledger_name]),
  );

/** A report's file name: what it is, the month, and "draft" until the month is signed. */
export const fileName = (report: ReportKey, month: string, signed: boolean, ext: string) =>
  `${REPORTS[report].toLowerCase().replace(/\s+/g, '-')}-${month.slice(0, 7)}${signed ? '' : '-draft'}.${ext}`;

export { tableCsv };

// ---------------------------------------------------------------- what feeds them

/** The month-end stock count, or the word that it wasn't counted. The entry moves inventory to what was counted. */
export async function recordStockCount(
  who: Who,
  month: string,
  input: { counted: boolean; value: string; note: string },
): Promise<ActResult> {
  const { from, to } = monthDays(month);
  let value: number | null = null;
  if (input.counted) {
    try {
      value = parseRupees(input.value);
    } catch {
      return {
        ok: false,
        message: input.value.trim()
          ? `The value "${input.value}" is unclear. Type it in rupees.`
          : 'Type the stock’s value at cost.',
      };
    }
  } else if (input.note.trim().length < 5) return { ok: false, message: 'Say why the stock wasn’t counted.' };
  if (today() < to) return { ok: false, message: 'The stock is counted on the month’s last day or after.' };
  try {
    const book = await rpc<number>('service', 'account_balance', {
      p_outlet: who.outletId,
      p_account: '1200',
      p_through: to,
      p_supplier: null,
    });
    const e =
      value === null
        ? null
        : stockCount({
            outletId: who.outletId,
            businessDate: to,
            idempotencyKey: `stock:${from}`,
            month: from,
            book: kobo(book),
            counted: kobo(value),
          });
    const r = await rpc<{ change: number }>('service', 'record_stock_count', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_month: from,
      p_counted: input.counted,
      p_value: value,
      p_note: input.note.trim() || null,
      p_entry: e ? wire(e) : null,
    });
    return {
      ok: true,
      note: !input.counted
        ? 'Marked not counted'
        : r.change === 0
          ? 'Counted: the books already agree'
          : 'Counted: the month’s food cost is adjusted',
    };
  } catch (x) {
    return { ok: false, message: message(x) };
  }
}

const money = (v: string): number | null => {
  if (!v.trim()) return 0;
  try {
    return parseRupees(v);
  } catch {
    return null;
  }
};

/** The GST printed on a bill. When the outlet claims input credit, it moves from purchases to input credit. */
export async function recordBillGst(
  who: Who,
  input: { documentId: number; gstin: string; taxable: string; cgst: string; sgst: string; igst: string },
): Promise<ActResult> {
  const taxable = money(input.taxable),
    cgst = money(input.cgst),
    sgst = money(input.sgst),
    igst = money(input.igst);
  for (const [v, what, raw] of [
    [taxable, 'taxable value', input.taxable],
    [cgst, 'CGST', input.cgst],
    [sgst, 'SGST', input.sgst],
    [igst, 'IGST', input.igst],
  ] as const) {
    if (v === null) return { ok: false, message: `The ${what} "${raw}" is unclear. Type it in rupees.` };
  }
  const tax = cgst! + sgst! + igst!;
  if (!taxable) return { ok: false, message: 'Type the taxable value the GST is on.' };
  if (tax <= 0) return { ok: false, message: 'Type the GST the bill charges.' };
  try {
    const [[doc], outlet] = await Promise.all([
      select<{
        id: number;
        business_date: string;
        invoice_no: string | null;
        printed_supplier: string | null;
        suppliers: { name: string } | null;
      }>(
        'service',
        `documents?select=id,business_date,invoice_no,printed_supplier,suppliers(name)&id=eq.${input.documentId}&outlet_id=eq.${who.outletId}`,
      ),
      outletBooks(who.outletId),
    ]);
    if (!doc) return { ok: false, message: 'No such bill at this outlet.' };
    const e = outlet.gst_input_credit
      ? billInputGst({
          outletId: who.outletId,
          businessDate: doc.business_date,
          idempotencyKey: `bill-gst:${doc.id}`,
          supplierName: doc.suppliers?.name ?? doc.printed_supplier ?? 'Supplier',
          ref: doc.invoice_no ?? '',
          gst: kobo(tax),
        })
      : null;
    const r = await rpc<{ claimed: boolean }>('service', 'record_bill_gst', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_document: doc.id,
      p_gstin: input.gstin.trim() || null,
      p_taxable: taxable,
      p_cgst: cgst,
      p_sgst: sgst,
      p_igst: igst,
      p_entry: e ? wire(e) : null,
    });
    return { ok: true, note: r.claimed ? 'Moved to input credit' : 'Kept for the register; it stays in purchases' };
  } catch (x) {
    return { ok: false, message: message(x) };
  }
}

export const setInputCredit = (who: Who, claims: boolean) =>
  rpc('service', 'set_gst_input_credit', { p_outlet: who.outletId, p_by: who.personId, p_claims: claims }).then(
    (): ActResult => ({ ok: true }),
    (x): ActResult => ({ ok: false, message: message(x) }),
  );

export const saveTallyNames = (who: Who, company: string, names: Record<string, string>) =>
  rpc<number>('service', 'set_tally_ledgers', {
    p_outlet: who.outletId,
    p_by: who.personId,
    p_company: company,
    p_names: names,
  }).then(
    (n): ActResult => ({ ok: true, note: `${n} ${n === 1 ? 'ledger' : 'ledgers'} named` }),
    (x): ActResult => ({ ok: false, message: message(x) }),
  );
