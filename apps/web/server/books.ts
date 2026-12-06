import { basisPoints, lockInstant, type EntryType } from '@ki/core';
import { rpc, select, type Who } from './db';

// Every figure here is computed from journal lines the reader is allowed to see. Nothing is stored or estimated.

export interface JournalLine { id: number; account_code: string; supplier_id: string | null; debit_kobo: number; credit_kobo: number }
export interface Entry {
  id: number; business_date: string; entry_type: EntryType; memo: string;
  posted_by: string | null; posted_at: string; linked_business_date: string | null; reverses_entry_id: number | null;
  hash: string; journal_lines: JournalLine[];
}

export const ENTRY_LABEL: Record<EntryType, string> = {
  opening: 'Opening balances', purchase: 'Purchase bill', credit_note: 'Credit note', payment: 'Supplier payment',
  advance: 'Supplier advance', cost: 'Cost', sales: 'Sales day', settlement: 'Card settlement',
  cash_count: 'Cash count', banking: 'Cash banked', adjustment: 'Adjustment', reversal: 'Reversal',
};

const ENTRY_SELECT = 'id,business_date,entry_type,memo,posted_by,posted_at,linked_business_date,reverses_entry_id,hash,'
  + 'journal_lines(id,account_code,supplier_id,debit_kobo,credit_kobo)';

export function entries(who: Who, outletId: string, opts: { date?: string } = {}) {
  const q = [`journal_entries?select=${ENTRY_SELECT}`, `outlet_id=eq.${outletId}`, 'order=id.desc', 'journal_lines.order=id'];
  if (opts.date) q.push(`business_date=eq.${opts.date}`);
  return select<Entry>(who, q.join('&'));
}

export const entryAmount = (e: Entry) => e.journal_lines.reduce((t, l) => t + l.debit_kobo, 0);

/** Business dates that have entries this reader can see, newest first. */
export async function businessDates(who: Who, outletId: string): Promise<string[]> {
  const rows = await select<{ business_date: string }>(who, `journal_entries?select=business_date&outlet_id=eq.${outletId}&order=business_date.desc`);
  return [...new Set(rows.map((r) => r.business_date))];
}

/**
 * Display names for whoever posted. People's rows are readable only by themselves today (people_self),
 * so names come through the server. Names only, nothing else about the person.
 */
export async function personNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const rows = await select<{ id: string; display_name: string }>('service', `people?select=id,display_name&id=in.(${wanted.join(',')})`);
  return new Map(rows.map((r) => [r.id, r.display_name]));
}

const lines = (es: Entry[], type: EntryType) => es.filter((e) => e.entry_type === type).flatMap((e) => e.journal_lines);
const total = (ls: JournalLine[], account: (code: string) => boolean, side: 'debit_kobo' | 'credit_kobo') =>
  ls.filter((l) => account(l.account_code)).reduce((t, l) => t + l[side], 0);

export interface DayFigures {
  purchases: { total: number; credit: number; cash: number; count: number };
  sales: { net: number; discounts: number; card: number } | null;
  cashDifference: number | null;   // counted − expected; negative is short
  costs: number | null;            // null when none are visible to this reader
  purchaseToSalesBp: number | null;
}

export function dayFigures(es: Entry[]): DayFigures {
  const bills = es.filter((e) => e.entry_type === 'purchase');
  const purchases = { total: 0, credit: 0, cash: 0, count: bills.length };
  for (const b of bills) {
    const amount = total(b.journal_lines, (c) => c === '5000', 'debit_kobo');
    purchases.total += amount;
    if (b.journal_lines.some((l) => l.account_code === '2000' && l.credit_kobo > 0)) purchases.credit += amount; else purchases.cash += amount;
  }
  const s = lines(es, 'sales');
  const sales = s.length ? {
    // Gross less discounts: sales, GST and (a floor outlet's, kept apart) service charge, never the tips owed to staff (2400).
    net: total(s, (c) => c === '4000' || c === '2300' || c === '4100', 'credit_kobo') - total(s, (c) => c === '4900', 'debit_kobo'),
    discounts: total(s, (c) => c === '4900', 'debit_kobo'),
    card: total(s, (c) => c === '1010', 'debit_kobo'),
  } : null;
  const cc = lines(es, 'cash_count');
  const costs = lines(es, 'cost');
  return {
    purchases,
    sales,
    cashDifference: cc.length ? total(cc, (c) => c === '6900', 'credit_kobo') - total(cc, (c) => c === '6900', 'debit_kobo') : null,
    costs: costs.length ? total(costs, (c) => c.startsWith('6'), 'debit_kobo') : null,
    // On net sales, after discounts, as in Insights.
    purchaseToSalesBp: sales && sales.net > 0 ? basisPoints(purchases.total, sales.net) : null,
  };
}

export interface DayStatus { state: 'open' | 'shift_closed' | 'locked' | 'final'; acceptsEntries: boolean; lockAt: Date; unlockedUntil: Date | null }

/** The database locks a day by the clock at 11:00 IST the next morning; a stored state only ever moves it further on. */
export async function dayStatus(who: Who, outletId: string, date: string): Promise<DayStatus> {
  const rows = await select<{ state: DayStatus['state']; unlocked_until: string | null }>(
    who, `business_days?select=state,unlocked_until&outlet_id=eq.${outletId}&business_date=eq.${date}`);
  const row = rows[0];
  const now = new Date();
  const lockAt = lockInstant(date);
  const unlockedUntil = row?.unlocked_until ? new Date(row.unlocked_until) : null;
  const stored = row?.state ?? 'open';
  const state = stored === 'final' ? 'final' : stored === 'locked' || now >= lockAt ? 'locked' : stored;
  const unlocked = !!unlockedUntil && now < unlockedUntil;
  return { state, acceptsEntries: unlocked || (state !== 'locked' && state !== 'final'), lockAt, unlockedUntil: unlocked ? unlockedUntil : null };
}

export interface SupplierBalance { supplier_id: string; name: string; owed_kobo: number }
export const supplierBalances = (who: Who, outletId: string) =>
  select<SupplierBalance>(who, `supplier_balances?select=supplier_id,name,owed_kobo&outlet_id=eq.${outletId}&order=name`);

export interface SupplierLedgerRow { id: number; debit_kobo: number; credit_kobo: number; journal_entries: { id: number; business_date: string; memo: string; entry_type: EntryType } }
export async function supplierLedger(who: Who, supplierId: string) {
  const [supplier] = await select<{ id: string; name: string; outlet_id: string }>(who, `suppliers?select=id,name,outlet_id&id=eq.${supplierId}`);
  const rows = await select<SupplierLedgerRow>(who,
    `journal_lines?select=id,debit_kobo,credit_kobo,journal_entries(id,business_date,memo,entry_type)&account_code=eq.2000&supplier_id=eq.${supplierId}&order=id`);
  let running = 0;
  return { supplier, rows: rows.map((r) => ({ ...r, balance: (running += r.credit_kobo - r.debit_kobo) })) };
}

export interface TrialBalanceRow { account_code: string; name: string; debit_kobo: number; credit_kobo: number }
export const trialBalance = (who: Who, outletId: string) =>
  select<TrialBalanceRow>(who, `trial_balance?select=account_code,name,debit_kobo,credit_kobo&outlet_id=eq.${outletId}&order=account_code`);

/** The seal check is a database function only the server may run; it returns the first broken entry, or null. */
export async function seal(who: Who, outletId: string): Promise<{ brokenAt: number | null; last: string | null }> {
  const brokenAt = await rpc<number | null>('service', 'verify_chain', { p_outlet: outletId });
  const [last] = await select<{ hash: string }>(who, `journal_entries?select=hash&outlet_id=eq.${outletId}&order=id.desc&limit=1`);
  return { brokenAt, last: last?.hash ?? null };
}
export const sealDigits = (hash: string) => hash.slice(0, 16).match(/.{4}/g)!.join(' ');

/** The newest date on or before today with entries, else today. */
export function defaultDate(dates: string[], today: string): string {
  return dates.find((d) => d <= today) ?? today;
}
export const neighbours = (dates: string[], date: string) => {
  const asc = [...dates].sort();
  return { prev: asc.filter((d) => d < date).pop() ?? null, next: asc.find((d) => d > date) ?? null };
};
