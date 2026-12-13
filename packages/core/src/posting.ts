import { type AccountCode, type CostHead, NEEDS_SUPPLIER } from './accounts';
import { type Kobo, ZERO, kobo, sum } from './money';
import { splitGst } from './sales';

export const RULE_VERSION = 'posting-1.1';

export type EntryType =
  | 'opening'
  | 'purchase'
  | 'credit_note'
  | 'payment'
  | 'advance'
  | 'cost'
  | 'sales'
  | 'settlement'
  | 'cash_count'
  | 'banking'
  | 'adjustment'
  | 'reversal'
  // The month's own entries (Phase 4): they post on the month's last day once it has ended.
  | 'stock_count'
  | 'input_gst';

export interface Line {
  account: AccountCode;
  debit: Kobo;
  credit: Kobo;
  supplierId?: string;
}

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

interface Base {
  outletId: string;
  businessDate: string;
  idempotencyKey: string;
}

const dr = (account: AccountCode, amount: Kobo, supplierId?: string): Line => ({
  account,
  debit: amount,
  credit: ZERO,
  ...(supplierId ? { supplierId } : {}),
});
const cr = (account: AccountCode, amount: Kobo, supplierId?: string): Line => ({
  account,
  debit: ZERO,
  credit: amount,
  ...(supplierId ? { supplierId } : {}),
});

/** The same rules the database enforces, checked before anything is sent to it. */
export function assertBalanced(e: Entry): Entry {
  if (e.lines.length < 2) throw new Error(`${e.memo}: an entry needs at least two lines`);
  for (const l of e.lines) {
    if (l.debit < 0 || l.credit < 0) throw new Error(`${e.memo}: negative amounts are not allowed`);
    if ((l.debit === 0) === (l.credit === 0))
      throw new Error(`${e.memo}: each line is a debit or a credit, not both or neither`);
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
  assertBalanced({
    outletId: b.outletId,
    businessDate: b.businessDate,
    idempotencyKey: b.idempotencyKey,
    type,
    memo,
    lines,
    ruleVersion: RULE_VERSION,
    ...extra,
  });

const positive = (what: string, k: Kobo) => {
  if (k <= 0) throw new Error(`${what} must be more than zero`);
};

/** Purchases book to 5000 (cost of sales); a month-end stock count adjusts them. Never to inventory without counts. */
export function purchase(
  i: Base & { supplierId?: string; supplierName: string; ref: string; amount: Kobo; mode: 'credit' | 'cash' },
): Entry {
  positive('A purchase', i.amount);
  if (i.mode === 'credit' && !i.supplierId) throw new Error('A credit purchase needs a supplier');
  return make(i, 'purchase', `Purchase bill, ${i.supplierName} ${i.ref}`.trim(), [
    dr('5000', i.amount),
    i.mode === 'credit' ? cr('2000', i.amount, i.supplierId) : cr('1000', i.amount),
  ]);
}

export function creditNote(i: Base & { supplierId: string; supplierName: string; ref: string; amount: Kobo }): Entry {
  positive('A credit note', i.amount);
  return make(i, 'credit_note', `Credit note, ${i.supplierName} ${i.ref}`, [
    dr('2000', i.amount, i.supplierId),
    cr('5000', i.amount),
  ]);
}

export function payment(
  i: Base & { supplierId: string; supplierName: string; amount: Kobo; method: 'bank' | 'cash'; reference: string },
): Entry {
  positive('A payment', i.amount);
  return make(i, 'payment', `Payment to ${i.supplierName}, ${i.reference}`, [
    dr('2000', i.amount, i.supplierId),
    cr(i.method === 'bank' ? '1020' : '1000', i.amount),
  ]);
}

/** Paying ahead of a bill goes to supplier advances, and only the owner can authorise it. */
export function advance(
  i: Base & { supplierId: string; supplierName: string; amount: Kobo; reference: string; method?: 'bank' | 'cash' },
): Entry {
  positive('An advance', i.amount);
  return make(i, 'advance', `Advance to ${i.supplierName}, ${i.reference}`, [
    dr('1400', i.amount, i.supplierId),
    cr(i.method === 'cash' ? '1000' : '1020', i.amount),
  ]);
}

/** An advance already paid, set against a bill once it arrives: the bill is no longer owed, the advance is used up. */
export function applyAdvance(i: Base & { supplierId: string; supplierName: string; amount: Kobo; ref: string }): Entry {
  positive('An advance applied', i.amount);
  return make(i, 'advance', `Advance applied, ${i.supplierName} ${i.ref}`, [
    dr('2000', i.amount, i.supplierId),
    cr('1400', i.amount, i.supplierId),
  ]);
}

export function cost(
  i: Base & { head: CostHead; what: string; amount: Kobo; paidBy: 'bank' | 'cash' | 'accrued' | 'staff' },
): Entry {
  positive('A cost', i.amount);
  const credit: AccountCode =
    i.paidBy === 'bank' ? '1020' : i.paidBy === 'cash' ? '1000' : i.paidBy === 'staff' ? '2210' : '2200';
  return make(i, 'cost', i.what, [dr(i.head, i.amount), cr(credit, i.amount)]);
}

/** A staff member paid back for a spend they made from their own pocket: 2210 down, the cash counter or the bank down. */
export function staffRepayment(
  i: Base & { what: string; person: string; amount: Kobo; paidFrom: 'cash' | 'bank' },
): Entry {
  positive('A repayment', i.amount);
  return make(i, 'payment', `Paid back to ${i.person}: ${i.what}`, [
    dr('2210', i.amount),
    cr(i.paidFrom === 'bank' ? '1020' : '1000', i.amount),
  ]);
}

/**
 * A sales day, from the POS report or (at a floor outlet) from the day's paid bills. Guests paid gross − discounts,
 * plus any tips, split by payment type: gross is in the including-tax form, with any round-off in it (readGross puts a
 * report's gross in that form when it is saved).
 *
 * Since Phase 1 each tax goes to its own account: `cgst`, `sgst` and `vat` (liquor carries state VAT, outside GST) to
 * 2310, 2320 and 2330, and they must add up to `taxesAndService`, which is then taxes only. The service charge,
 * `service`, goes to 4100 (service charge income) and `tips`, paid on top of the bills, to 2400. UPI (`upi`, part of
 * `transfer`) waits in 1015 UPI clearing until it settles; the rest of `transfer` (bank transfers) is in the bank.
 * A report saved before the split gives none of cgst, sgst, vat or upi: its taxes go to 2300, as M1 posted them, and
 * its transfers to the bank. The day close refuses that shape; it is kept for reading old days.
 */
export function salesDay(
  i: Base & {
    gross: Kobo;
    discounts: Kobo;
    taxesAndService: Kobo;
    card: Kobo;
    cash: Kobo;
    transfer: Kobo;
    guestCredit: Kobo;
    service?: Kobo;
    tips?: Kobo;
    cgst?: Kobo;
    sgst?: Kobo;
    vat?: Kobo;
    upi?: Kobo;
    swiggy?: Kobo;
    zomato?: Kobo;
    district?: Kobo;
  },
): Entry {
  const service = i.service ?? ZERO;
  const tips = i.tips ?? ZERO;
  if (service < 0) throw new Error("Service charge can't be negative");
  if (tips < 0) throw new Error("Tips can't be negative");
  const swiggy = i.swiggy ?? ZERO,
    zomato = i.zomato ?? ZERO,
    district = i.district ?? ZERO;
  if (swiggy < 0 || zomato < 0 || district < 0) throw new Error("What a platform owes can't be negative");
  const paid = sum([i.card, i.cash, i.transfer, i.guestCredit, swiggy, zomato, district]);
  const net = kobo(i.gross - i.discounts);
  if (tips > 0) {
    if (paid !== net + tips)
      throw new Error(`Payment split ${paid} does not equal gross minus discounts ${net} plus tips ${tips}`);
  } else if (paid !== net) throw new Error(`Payment split ${paid} does not equal gross minus discounts ${net}`);
  if (i.taxesAndService < 0 || i.taxesAndService + service > i.gross)
    throw new Error('Taxes and service charge must be between zero and gross');
  const split = i.cgst !== undefined || i.sgst !== undefined || i.vat !== undefined;
  const cgst = i.cgst ?? ZERO,
    sgst = i.sgst ?? ZERO,
    vat = i.vat ?? ZERO;
  if (split && (cgst < 0 || sgst < 0 || vat < 0 || cgst + sgst + vat !== i.taxesAndService)) {
    throw new Error(`CGST ${cgst}, SGST ${sgst} and VAT ${vat} must add up to the taxes ${i.taxesAndService}`);
  }
  const upi = i.upi ?? ZERO;
  if (upi < 0 || upi > i.transfer) throw new Error(`UPI ${upi} must be between zero and the transfers ${i.transfer}`);
  const lines: Line[] = [];
  if (i.card > 0) lines.push(dr('1010', i.card));
  if (i.cash > 0) lines.push(dr('1000', i.cash));
  if (upi > 0) lines.push(dr('1015', upi));
  if (i.transfer - upi > 0) lines.push(dr('1020', kobo(i.transfer - upi)));
  if (i.guestCredit > 0) lines.push(dr('1100', i.guestCredit));
  // What each platform collected from its guests, owed until its payout.
  if (swiggy > 0) lines.push(dr('1110', swiggy));
  if (zomato > 0) lines.push(dr('1120', zomato));
  if (district > 0) lines.push(dr('1130', district));
  if (i.discounts > 0) lines.push(dr('4900', i.discounts));
  lines.push(cr('4000', kobo(i.gross - i.taxesAndService - service)));
  if (split) {
    if (cgst > 0) lines.push(cr('2310', cgst));
    if (sgst > 0) lines.push(cr('2320', sgst));
    if (vat > 0) lines.push(cr('2330', vat));
  } else if (i.taxesAndService > 0) lines.push(cr('2300', i.taxesAndService));
  if (service > 0) lines.push(cr('4100', service));
  if (tips > 0) lines.push(cr('2400', tips));
  return make(i, 'sales', `Sales, ${i.businessDate}`, lines);
}

export function settlement(i: Base & { cardSales: Kobo; received: Kobo; fees: Kobo; reference: string }): Entry {
  if (i.received + i.fees !== i.cardSales)
    throw new Error(`Settlement ${i.received} + fees ${i.fees} does not equal card sales ${i.cardSales}`);
  const lines: Line[] = [dr('1020', i.received)];
  if (i.fees > 0) lines.push(dr('6700', i.fees));
  lines.push(cr('1010', i.cardSales));
  return make(i, 'settlement', `Card settlement, ${i.reference}`, lines);
}

/**
 * A day's UPI money arriving in the bank, less any fees: UPI clearing (1015) is emptied for the day. A QR that pays
 * the bank directly has no fee: received is the whole UPI figure.
 */
export function upiSettlement(i: Base & { upiSales: Kobo; received: Kobo; fees: Kobo; reference: string }): Entry {
  positive('UPI sales to settle', i.upiSales);
  if (i.received < 0 || i.fees < 0 || i.received + i.fees !== i.upiSales)
    throw new Error(`UPI settlement ${i.received} + fees ${i.fees} does not equal UPI sales ${i.upiSales}`);
  const lines: Line[] = [];
  if (i.received > 0) lines.push(dr('1020', i.received));
  if (i.fees > 0) lines.push(dr('6700', i.fees));
  lines.push(cr('1015', i.upiSales));
  return make(i, 'settlement', `UPI settlement, ${i.reference}`, lines);
}

/**
 * A card or UPI settlement as the acquirer or payment gateway paid it, for one day or several, or part of one: the
 * sales it clears (`gross`) leave the clearing account (1010 card, 1015 UPI); what reached the bank, the fee (6700) and
 * the GST charged on the fee (1300, input credit) make it up.
 */
export function settlementBatch(
  i: Base & { channel: 'card' | 'upi'; gross: Kobo; fee: Kobo; feeGst: Kobo; reference: string },
): Entry {
  positive('A settlement', i.gross);
  if (i.fee < 0 || i.feeGst < 0) throw new Error("Fees can't be negative");
  const net = i.gross - i.fee - i.feeGst;
  if (net < 0) throw new Error(`The fees ${i.fee + i.feeGst} are more than the settlement ${i.gross}`);
  const lines: Line[] = [];
  if (net > 0) lines.push(dr('1020', kobo(net)));
  if (i.fee > 0) lines.push(dr('6700', i.fee));
  if (i.feeGst > 0) lines.push(dr('1300', i.feeGst));
  lines.push(cr(i.channel === 'card' ? '1010' : '1015', i.gross));
  return make(i, 'settlement', `${i.channel === 'card' ? 'Card' : 'UPI'} settlement, ${i.reference}`, lines);
}

export type PayoutPlatform = 'swiggy' | 'zomato' | 'district';
export const PLATFORM_ACCOUNT: Record<PayoutPlatform, AccountCode> = {
  swiggy: '1110',
  zomato: '1120',
  district: '1130',
};
const PLATFORM_LABEL: Record<PayoutPlatform, string> = { swiggy: 'Swiggy', zomato: 'Zomato', district: 'District' };

/** A platform payout's figures: the order value it clears and every deduction, and what reached the bank. */
export interface PayoutFigures {
  orders: Kobo;
  commission: Kobo;
  commissionGst: Kobo;
  tds: Kobo;
  tcs: Kobo;
  /** GST the platform paid on the orders itself (section 9(5)): it isn't the restaurant's to pay. Accountant to confirm. */
  gstPaid: Kobo;
  /** Other deductions (positive: refunds, penalties, promotions) or additions (negative). */
  adjustments: number;
  net: Kobo;
}

/**
 * A platform payout. The platform's receivable is cleared by the order value; commission to 6750 and the GST on it to
 * 1300 (input credit); TDS (1310) and TCS (1320) are tax credits; GST the platform paid under section 9(5) comes back
 * out of what the sales entry put in CGST and SGST payable (half each, the odd paisa to CGST); other deductions to 6760
 * (an addition is a credit there); what reached the bank to 1020.
 */
export function platformPayout(i: Base & PayoutFigures & { platform: PayoutPlatform; utr: string }): Entry {
  positive("A payout's order value", i.orders);
  for (const [what, k] of [
    ['Commission', i.commission],
    ['GST on commission', i.commissionGst],
    ['TDS', i.tds],
    ['TCS', i.tcs],
    ['GST paid by the platform', i.gstPaid],
    ['The payout', i.net],
  ] as const) {
    if (k < 0) throw new Error(`${what} can't be negative`);
  }
  if (i.orders - i.commission - i.commissionGst - i.tds - i.tcs - i.gstPaid - i.adjustments !== i.net) {
    throw new Error(`Order value ${i.orders} less the deductions isn't the payout ${i.net}`);
  }
  const gst = splitGst(i.gstPaid);
  const lines: Line[] = [];
  if (i.net > 0) lines.push(dr('1020', i.net));
  if (i.commission > 0) lines.push(dr('6750', i.commission));
  if (i.commissionGst > 0) lines.push(dr('1300', i.commissionGst));
  if (i.tds > 0) lines.push(dr('1310', i.tds));
  if (i.tcs > 0) lines.push(dr('1320', i.tcs));
  if (gst.cgst > 0) lines.push(dr('2310', gst.cgst));
  if (gst.sgst > 0) lines.push(dr('2320', gst.sgst));
  if (i.adjustments > 0) lines.push(dr('6760', kobo(i.adjustments)));
  if (i.adjustments < 0) lines.push(cr('6760', kobo(-i.adjustments)));
  lines.push(cr(PLATFORM_ACCOUNT[i.platform], i.orders));
  return make(i, 'settlement', `${PLATFORM_LABEL[i.platform]} payout, ${i.utr}`, lines);
}

/** Cash taken from the cash counter to the bank. */
/**
 * The month-end stock count: inventory (1200) moves from what the books held to what was counted, against stock change
 * (5100). More stock than the books held makes the month's food cost smaller. None when nothing moves.
 */
export function stockCount(i: Base & { month: string; book: Kobo; counted: Kobo }): Entry | null {
  if (i.counted < 0) throw new Error("A stock count can't be below zero");
  const delta = i.counted - i.book;
  if (delta === 0) return null;
  const label = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${i.month.slice(0, 7)}-01T00:00:00Z`),
  );
  return make(
    i,
    'stock_count',
    `Stock count, ${label}`,
    delta > 0
      ? [dr('1200', kobo(delta)), cr('5100', kobo(delta))]
      : [dr('5100', kobo(-delta)), cr('1200', kobo(-delta))],
  );
}

/** The GST on a purchase bill, moved from purchases (5000) to input credit (1300) when the outlet claims it. */
export function billInputGst(i: Base & { supplierName: string; ref: string; gst: Kobo }): Entry {
  positive('The GST', i.gst);
  return make(i, 'input_gst', `Input GST, ${i.supplierName} ${i.ref}`.trim(), [dr('1300', i.gst), cr('5000', i.gst)]);
}

export function banking(i: Base & { amount: Kobo; reference: string }): Entry {
  positive('A deposit', i.amount);
  return make(i, 'banking', `Cash banked, ${i.reference}`, [dr('1020', i.amount), cr('1000', i.amount)]);
}

/** Returns null when the count matches exactly. */
export function cashCount(i: Base & { expected: Kobo; counted: Kobo }): Entry | null {
  const diff = i.counted - i.expected;
  if (diff === 0) return null;
  const k = kobo(Math.abs(diff));
  return make(
    i,
    'cash_count',
    'Cash count difference',
    diff < 0 ? [dr('6900', k), cr('1000', k)] : [dr('1000', k), cr('6900', k)],
  );
}

/** A correction is never an edit: the original stays, and a mirror entry cancels it, linked to it. */
export function reversal(original: Entry, i: Base & { reason: string }): Entry {
  if (!i.reason.trim()) throw new Error('A reversal needs a reason');
  const lines = original.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
  return make(i, 'reversal', `Reversal of "${original.memo}": ${i.reason}`, lines, {
    reverses: original.idempotencyKey,
  });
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
