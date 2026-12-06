import { type AccountCode, type CostHead, NEEDS_SUPPLIER } from './accounts';
import { type Kobo, ZERO, kobo, sum } from './money';

export const RULE_VERSION = 'posting-1.0';

export type EntryType =
  | 'opening' | 'purchase' | 'credit_note' | 'payment' | 'advance' | 'cost'
  | 'sales' | 'settlement' | 'cash_count' | 'banking' | 'adjustment' | 'reversal';

export interface Line { account: AccountCode; debit: Kobo; credit: Kobo; supplierId?: string }

export interface Entry {
  outletId: string;
  businessDate: string; // YYYY-MM-DD, India business day
  type: EntryType;
  memo: string;
  idempotencyKey: string;
  ruleVersion: string;
  lines: Line[];
  reverses?: string; // idempotency key of the entry this reverses
}

interface Base { outletId: string; businessDate: string; idempotencyKey: string }

const dr = (account: AccountCode, amount: Kobo, supplierId?: string): Line =>
  ({ account, debit: amount, credit: ZERO, ...(supplierId ? { supplierId } : {}) });
const cr = (account: AccountCode, amount: Kobo, supplierId?: string): Line =>
  ({ account, debit: ZERO, credit: amount, ...(supplierId ? { supplierId } : {}) });

/** The same rules the database enforces, checked before anything is sent to it. */
export function assertBalanced(e: Entry): Entry {
  if (e.lines.length < 2) throw new Error(`${e.memo}: an entry needs at least two lines`);
  for (const l of e.lines) {
    if (l.debit < 0 || l.credit < 0) throw new Error(`${e.memo}: negative amounts are not allowed`);
    if ((l.debit === 0) === (l.credit === 0)) throw new Error(`${e.memo}: each line is a debit or a credit, not both or neither`);
    const needs = NEEDS_SUPPLIER.has(l.account);
    if (needs && !l.supplierId) throw new Error(`${e.memo}: account ${l.account} needs a supplier`);
    if (!needs && l.supplierId) throw new Error(`${e.memo}: account ${l.account} does not take a supplier`);
  }
  const d = sum(e.lines.map((l) => l.debit));
  const c = sum(e.lines.map((l) => l.credit));
  if (d !== c) throw new Error(`${e.memo}: debits ${d} do not equal credits ${c}`);
  return e;
}

const make = (b: Base, type: EntryType, memo: string, lines: Line[], extra: Partial<Entry> = {}): Entry =>
  assertBalanced({ outletId: b.outletId, businessDate: b.businessDate, idempotencyKey: b.idempotencyKey, type, memo, lines, ruleVersion: RULE_VERSION, ...extra });

const positive = (what: string, k: Kobo) => { if (k <= 0) throw new Error(`${what} must be more than zero`); };

/** Purchases book to 5000 (cost of sales); a month-end stock count adjusts them. Never to inventory without counts. */
export function purchase(i: Base & { supplierId?: string; supplierName: string; ref: string; amount: Kobo; mode: 'credit' | 'cash' }): Entry {
  positive('A purchase', i.amount);
  if (i.mode === 'credit' && !i.supplierId) throw new Error('A credit purchase needs a supplier');
  return make(i, 'purchase', `Purchase bill, ${i.supplierName} ${i.ref}`.trim(), [
    dr('5000', i.amount),
    i.mode === 'credit' ? cr('2000', i.amount, i.supplierId) : cr('1000', i.amount),
  ]);
}

export function creditNote(i: Base & { supplierId: string; supplierName: string; ref: string; amount: Kobo }): Entry {
  positive('A credit note', i.amount);
  return make(i, 'credit_note', `Credit note, ${i.supplierName} ${i.ref}`, [dr('2000', i.amount, i.supplierId), cr('5000', i.amount)]);
}

export function payment(i: Base & { supplierId: string; supplierName: string; amount: Kobo; method: 'bank' | 'cash'; reference: string }): Entry {
  positive('A payment', i.amount);
  return make(i, 'payment', `Payment to ${i.supplierName}, ${i.reference}`, [dr('2000', i.amount, i.supplierId), cr(i.method === 'bank' ? '1020' : '1000', i.amount)]);
}

/** Paying ahead of a bill goes to supplier advances, and only the owner can authorise it. */
export function advance(i: Base & { supplierId: string; supplierName: string; amount: Kobo; reference: string; method?: 'bank' | 'cash' }): Entry {
  positive('An advance', i.amount);
  return make(i, 'advance', `Advance to ${i.supplierName}, ${i.reference}`, [dr('1400', i.amount, i.supplierId), cr(i.method === 'cash' ? '1000' : '1020', i.amount)]);
}

/** An advance already paid, set against a bill once it arrives: the bill is no longer owed, the advance is used up. */
export function applyAdvance(i: Base & { supplierId: string; supplierName: string; amount: Kobo; ref: string }): Entry {
  positive('An advance applied', i.amount);
  return make(i, 'advance', `Advance applied, ${i.supplierName} ${i.ref}`, [dr('2000', i.amount, i.supplierId), cr('1400', i.amount, i.supplierId)]);
}

export function cost(i: Base & { head: CostHead; what: string; amount: Kobo; paidBy: 'bank' | 'cash' | 'accrued' }): Entry {
  positive('A cost', i.amount);
  const credit: AccountCode = i.paidBy === 'bank' ? '1020' : i.paidBy === 'cash' ? '1000' : '2200';
  return make(i, 'cost', i.what, [dr(i.head, i.amount), cr(credit, i.amount)]);
}

/**
 * A sales day, from the POS report or (at a floor outlet) from the day's paid bills. Guests paid gross − discounts,
 * plus any tips, split by payment type: gross is in the including-tax form, with any round-off in it (readGross puts a
 * report's gross in that form when it is saved).
 * `taxesAndService` inside gross go to 2300 (GST and VAT payable): for a POS report that is GST and any service charge
 * together, as M1 posted it. A floor outlet's bills keep the service charge apart: `service` goes to 4100 (service
 * charge income), and `tips`, paid on top of the bills, to 2400 (tips owed to staff). Both default to 0, so a POS
 * report's entry is unchanged.
 */
export function salesDay(i: Base & {
  gross: Kobo; discounts: Kobo; taxesAndService: Kobo; card: Kobo; cash: Kobo; transfer: Kobo; guestCredit: Kobo;
  service?: Kobo; tips?: Kobo;
}): Entry {
  const service = i.service ?? ZERO;
  const tips = i.tips ?? ZERO;
  if (service < 0) throw new Error('Service charge can\'t be negative');
  if (tips < 0) throw new Error('Tips can\'t be negative');
  const paid = sum([i.card, i.cash, i.transfer, i.guestCredit]);
  const net = kobo(i.gross - i.discounts);
  if (tips > 0) {
    if (paid !== net + tips) throw new Error(`Payment split ${paid} does not equal gross minus discounts ${net} plus tips ${tips}`);
  } else if (paid !== net) throw new Error(`Payment split ${paid} does not equal gross minus discounts ${net}`);
  if (i.taxesAndService < 0 || i.taxesAndService + service > i.gross) throw new Error('Taxes and service charge must be between zero and gross');
  const lines: Line[] = [];
  if (i.card > 0) lines.push(dr('1010', i.card));
  if (i.cash > 0) lines.push(dr('1000', i.cash));
  if (i.transfer > 0) lines.push(dr('1020', i.transfer));
  if (i.guestCredit > 0) lines.push(dr('1100', i.guestCredit));
  if (i.discounts > 0) lines.push(dr('4900', i.discounts));
  lines.push(cr('4000', kobo(i.gross - i.taxesAndService - service)));
  if (i.taxesAndService > 0) lines.push(cr('2300', i.taxesAndService));
  if (service > 0) lines.push(cr('4100', service));
  if (tips > 0) lines.push(cr('2400', tips));
  return make(i, 'sales', `Sales, ${i.businessDate}`, lines);
}

export function settlement(i: Base & { cardSales: Kobo; received: Kobo; fees: Kobo; reference: string }): Entry {
  if (i.received + i.fees !== i.cardSales) throw new Error(`Settlement ${i.received} + fees ${i.fees} does not equal card sales ${i.cardSales}`);
  const lines: Line[] = [dr('1020', i.received)];
  if (i.fees > 0) lines.push(dr('6700', i.fees));
  lines.push(cr('1010', i.cardSales));
  return make(i, 'settlement', `Card settlement, ${i.reference}`, lines);
}

/** Cash taken from the till to the bank. */
export function banking(i: Base & { amount: Kobo; reference: string }): Entry {
  positive('A deposit', i.amount);
  return make(i, 'banking', `Cash banked, ${i.reference}`, [dr('1020', i.amount), cr('1000', i.amount)]);
}

/** Returns null when the count matches exactly. */
export function cashCount(i: Base & { expected: Kobo; counted: Kobo }): Entry | null {
  const diff = i.counted - i.expected;
  if (diff === 0) return null;
  const k = kobo(Math.abs(diff));
  return make(i, 'cash_count', 'Cash count difference', diff < 0 ? [dr('6900', k), cr('1000', k)] : [dr('1000', k), cr('6900', k)]);
}

/** A correction is never an edit: the original stays, and a mirror entry cancels it, linked to it. */
export function reversal(original: Entry, i: Base & { reason: string }): Entry {
  if (!i.reason.trim()) throw new Error('A reversal needs a reason');
  const lines = original.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
  return make(i, 'reversal', `Reversal of "${original.memo}": ${i.reason}`, lines, { reverses: original.idempotencyKey });
}

export function opening(i: Base & { cash: Kobo; bank: Kobo; suppliers: { id: string; amount: Kobo }[] }): Entry {
  const lines: Line[] = [];
  if (i.cash > 0) lines.push(dr('1000', i.cash));
  if (i.bank > 0) lines.push(dr('1020', i.bank));
  for (const s of i.suppliers) if (s.amount > 0) lines.push(cr('2000', s.amount, s.id));
  const gap = sum(lines.map((l) => l.debit)) - sum(lines.map((l) => l.credit));
  if (gap > 0) lines.push(cr('3900', kobo(gap)));
  if (gap < 0) lines.push(dr('3900', kobo(-gap)));
  return make(i, 'opening', 'Balances brought forward, agreed to supplier statements', lines);
}
