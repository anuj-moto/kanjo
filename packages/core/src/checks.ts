import { type Kobo, basisPoints, formatRupees as f, sum, times, kobo } from './money';
import { DEFAULT_POLICY, type Policy } from './policy';

/**
 * C-A-P checks run in code on what Claude read and what people typed.
 * Claude never decides whether a bill passes; these functions do, the same way every time.
 */
export type Verdict = 'post' | 'exception' | 'owner' | 'question' | 'blocked';
const RANK: Record<Verdict, number> = { post: 0, exception: 1, owner: 2, question: 3, blocked: 4 };

export const CHECKS_VERSION = 'checks-1.3';

export interface Check {
  code: 'C' | 'A' | 'P' | 'D';
  name: string;
  ok: boolean;
  detail?: string;
}
/** What tripped, in words a screen can branch on without reading the reasons. */
export type Flag =
  | 'missing'
  | 'unreadable'
  | 'typed_differs'
  | 'reads_disagree'
  | 'arithmetic'
  | 'edited'
  | 'no_order'
  | 'order'
  | 'price'
  | 'price_owner'
  | 'cash'
  | 'date'
  | 'duplicate'
  | 'possible_duplicate';
export interface Outcome {
  verdict: Verdict;
  checks: Check[];
  reasons: string[];
  flags: Flag[];
  policyVersion: string;
  ruleVersion: string;
}

export interface BillLine {
  item: string;
  qty: number;
  unitPrice: Kobo;
  amount: Kobo;
}
export interface BillRead {
  status: 'read' | 'unclear' | 'absent';
  total: Kobo | null;
  lines: BillLine[];
  subtotal?: Kobo;
  discount?: Kobo;
  tax?: Kobo;
  freight?: Kobo;
  roundOff?: Kobo; // the size of a printed round-off; bills print its direction every way, so it isn't read
}
export interface BillInput {
  supplierId: string | null;
  invoiceNo: string | null;
  noInvoiceNoPrinted?: boolean;
  billDate: string | null;
  mode: 'credit' | 'cash' | null;
  hasBillPhoto: boolean;
  hasGoodsPhoto: boolean;
  typedTotal: Kobo | null; // typed by the receiver before seeing Claude's reading
  reads: [BillRead, BillRead]; // two independent readings
  lines?: BillLine[]; // the lines as confirmed by the person; the first reading's lines otherwise
  edits?: string[]; // fields changed away from what both readings clearly agreed on
}
export interface BillContext {
  order: { kind: 'approved' | 'standing'; expectedTotal: Kobo | null } | { kind: 'none' }; // null: the order has unpriced items
  lastApprovedPrice: Record<string, Kobo>;
  postedInvoiceKeys: ReadonlySet<string>;
  sameAmountWithinWindow: boolean;
  today: string;
  cashInTill?: Kobo | null; // what the books say the cash counter holds now, before today's cash sales; unknown: not checked
}

export const invoiceKey = (supplierId: string, invoiceNo: string) => `${supplierId}|${invoiceNo.trim().toUpperCase()}`;
/** A percentage with one decimal, or two when one would round down onto the limit it is over (5.04% is not "5.0%"). */
const pct = (bp: number, limitBp?: number) => {
  const one = (bp / 100).toFixed(1);
  return `${limitBp !== undefined && bp > limitBp && Math.round(Number(one) * 100) <= limitBp ? (bp / 100).toFixed(2) : one}%`;
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function checkBill(input: BillInput, ctx: BillContext, policy: Policy = DEFAULT_POLICY): Outcome {
  const checks: Check[] = [];
  const reasons: string[] = [];
  const flags: Flag[] = [];
  let verdict: Verdict = 'post';
  const escalate = (v: Verdict) => {
    if (RANK[v] > RANK[verdict]) verdict = v;
  };

  // C: complete
  const missing: string[] = [];
  if (!input.supplierId) missing.push('supplier');
  if (!input.invoiceNo && !input.noInvoiceNoPrinted) missing.push('invoice number');
  if (!input.billDate) missing.push('bill date');
  if (!input.mode) missing.push('cash or credit');
  if (!input.hasBillPhoto) missing.push('bill photo');
  if (!input.hasGoodsPhoto) missing.push('goods photo');
  if (input.typedTotal === null) missing.push('typed total');
  const unclear = input.reads.some((r) => r.status !== 'read' || r.total === null);
  const cDetail = missing.length
    ? `Missing: ${missing.join(', ')}`
    : unclear
      ? 'The total cannot be read on the photo'
      : undefined;
  checks.push({ code: 'C', name: 'Complete', ok: !cDetail, ...(cDetail ? { detail: cDetail } : {}) });
  if (cDetail) {
    escalate('question');
    reasons.push(cDetail);
    flags.push(missing.length ? 'missing' : 'unreadable');
  }

  const [r1, r2] = input.reads;
  const lines = input.lines ?? r1.lines;

  // A: adds up
  const arith: string[] = [];
  let rounded: string | undefined;
  let readsDisagree = false;
  if (!unclear && r1.total !== null && r2.total !== null) {
    if (r1.total !== r2.total) {
      readsDisagree = true;
      flags.push('reads_disagree');
      arith.push(`The two readings disagree (${f(r1.total)} vs ${f(r2.total)})`);
    }
    if (input.typedTotal !== null && input.typedTotal !== r1.total) {
      readsDisagree = true;
      flags.push('typed_differs');
      arith.push(`Typed total ${f(input.typedTotal)} differs from the reading ${f(r1.total)}`);
    }
    const sums = arith.length;
    for (const l of lines) {
      const calc = times(l.unitPrice, l.qty);
      if (Math.abs(calc - l.amount) > policy.lineRounding)
        arith.push(`${l.item}: ${l.qty} × ${f(l.unitPrice)} is ${f(calc)}, the line says ${f(l.amount)}`);
    }
    if (lines.length) {
      const linesTotal = sum(lines.map((l) => l.amount));
      if (r1.subtotal !== undefined && r1.subtotal !== linesTotal)
        arith.push(`Lines add to ${f(linesTotal)}, the subtotal says ${f(r1.subtotal)}`);
      const expected = kobo(linesTotal - (r1.discount ?? 0) + (r1.tax ?? 0) + (r1.freight ?? 0));
      // Indian bills round the amount payable to the rupee: a gap up to lineRounding is a round-off, printed or not.
      const gap = r1.total - expected;
      if (Math.abs(gap) > policy.lineRounding) {
        const parts = [r1.tax ? 'tax' : '', r1.discount ? 'discount' : '', r1.freight ? 'freight' : ''].filter(Boolean);
        const what = parts.length
          ? ` with ${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' and ' : ''}${parts.at(-1)}`
          : '';
        arith.push(`Lines${what} add to ${f(expected)}, the total says ${f(r1.total)}`);
      } else if (gap !== 0) {
        rounded = `Total rounded ${gap > 0 ? 'up' : 'down'} by ${f(Math.abs(gap))}${r1.roundOff === Math.abs(gap) ? ', as the bill prints' : `, within the ${f(policy.lineRounding)} allowed`}`;
      }
    }
    if (arith.length > sums) flags.push('arithmetic');
    if (input.edits?.length) {
      flags.push('edited');
      arith.push(`Changed after reading: ${input.edits.join(', ')}`);
    }
  }
  checks.push({
    code: 'A',
    name: 'Adds up',
    ok: arith.length === 0,
    ...(arith.length ? { detail: arith.join('; ') } : rounded ? { detail: rounded } : {}),
  });
  if (arith.length) {
    escalate(readsDisagree ? 'question' : 'exception');
    reasons.push(...arith);
  }

  // P: makes sense
  const plaus: string[] = [];
  let needsOwner = false;
  if (!unclear && r1.total !== null) {
    const total = r1.total;
    if (ctx.order.kind === 'none') {
      if (total > policy.noOrderLimit) {
        plaus.push(`No order, and ${f(total)} is above the ${f(policy.noOrderLimit)} limit`);
        needsOwner = true;
        flags.push('no_order');
      }
    } else if (ctx.order.expectedTotal !== null) {
      const off = Math.abs(basisPoints(total - ctx.order.expectedTotal, ctx.order.expectedTotal));
      if (off > policy.orderTotalTolerancePct * 100) {
        plaus.push(
          `Total is ${pct(off, policy.orderTotalTolerancePct * 100)} away from the order (limit ${policy.orderTotalTolerancePct}%)`,
        );
        flags.push('order');
      }
    }
    for (const l of lines) {
      const last = ctx.lastApprovedPrice[l.item];
      if (last === undefined) continue;
      const change = basisPoints(l.unitPrice - last, last);
      if (change > policy.unitPriceTolerancePct * 100) {
        plaus.push(
          `${l.item} at ${f(l.unitPrice)} is ${pct(change, policy.unitPriceTolerancePct * 100)} above the last approved ${f(last)}`,
        );
        const owner = change > policy.ownerApprovalPricePct * 100;
        if (owner) needsOwner = true;
        if (!flags.includes(owner ? 'price_owner' : 'price')) flags.push(owner ? 'price_owner' : 'price');
      }
    }
    // Cash that the books say isn't in the cash counter: the owner decides, knowing it (the cash may have come from today's takings or elsewhere).
    if (input.mode === 'cash' && ctx.cashInTill != null && total > ctx.cashInTill) {
      plaus.push(
        `Paid ${f(total)} in cash, but the cash counter should hold only ${f(kobo(Math.max(0, ctx.cashInTill)))} before today's cash sales`,
      );
      needsOwner = true;
      flags.push('cash');
    }
    if (input.billDate) {
      if (input.billDate > ctx.today) {
        plaus.push('The bill date is in the future');
        flags.push('date');
      } else if (daysBetween(input.billDate, ctx.today) > policy.maxBillAgeDays) {
        plaus.push(`The bill is more than ${policy.maxBillAgeDays} days old`);
        flags.push('date');
      }
    }
  }
  checks.push({
    code: 'P',
    name: 'Makes sense',
    ok: plaus.length === 0,
    ...(plaus.length ? { detail: plaus.join('; ') } : {}),
  });
  if (plaus.length) {
    escalate(needsOwner ? 'owner' : 'exception');
    reasons.push(...plaus);
  }

  // D: not a duplicate
  const dup = !!(
    input.supplierId &&
    input.invoiceNo &&
    ctx.postedInvoiceKeys.has(invoiceKey(input.supplierId, input.invoiceNo))
  );
  const maybe = !dup && ctx.sameAmountWithinWindow;
  const dDetail = dup
    ? 'This invoice is already posted'
    : maybe
      ? `Same supplier and amount within ${policy.duplicateWindowMinutes} minutes`
      : undefined;
  checks.push({ code: 'D', name: 'Not a duplicate', ok: !dDetail, ...(dDetail ? { detail: dDetail } : {}) });
  if (dup) {
    escalate('blocked');
    reasons.push(dDetail!);
    flags.push('duplicate');
  } else if (maybe) {
    escalate('exception');
    reasons.push(dDetail!);
    flags.push('possible_duplicate');
  }

  return { verdict, checks, reasons, flags, policyVersion: policy.version, ruleVersion: CHECKS_VERSION };
}

export interface PosReport {
  gross: Kobo;
  discounts: Kobo;
  covers: number;
  bills: number;
  card: Kobo;
  cash: Kobo;
  transfer: Kobo;
  guestCredit: Kobo;
  voids: { amount: Kobo; reason?: string }[];
}

export function checkSalesDay(pos: PosReport, slipTotal: Kobo | null) {
  const net = kobo(pos.gross - pos.discounts);
  const split = sum([pos.card, pos.cash, pos.transfer, pos.guestCredit]);
  const checks: Check[] = [
    {
      code: 'A',
      name: 'Payment split equals the bills',
      ok: split === net,
      ...(split !== net ? { detail: `${f(split)} vs ${f(net)}` } : {}),
    },
    {
      code: 'A',
      name: 'Card slip equals POS card',
      ok: slipTotal === pos.card,
      ...(slipTotal !== pos.card
        ? { detail: slipTotal === null ? 'No slip photo yet' : `Slip ${f(slipTotal)}, POS ${f(pos.card)}` }
        : {}),
    },
    { code: 'C', name: 'Every void has a reason', ok: pos.voids.every((v) => !!v.reason?.trim()) },
    { code: 'P', name: 'Discounts within gross', ok: pos.discounts >= 0 && pos.discounts <= pos.gross },
  ];
  return {
    verdict: checks.every((c) => c.ok) ? ('post' as const) : ('exception' as const),
    checks,
    net,
    averagePerCover: pos.covers ? kobo(Math.round(pos.gross / pos.covers / 100) * 100) : null,
    averagePerBill: pos.bills ? kobo(Math.round(pos.gross / pos.bills / 100) * 100) : null,
  };
}

export function checkCashCount(
  i: { openingFloat: Kobo; cashSales: Kobo; cashPurchases: Kobo; cashCosts: Kobo; banked: Kobo; counted: Kobo },
  policy: Policy = DEFAULT_POLICY,
) {
  const expected = kobo(i.openingFloat + i.cashSales - i.cashPurchases - i.cashCosts - i.banked);
  const difference = kobo(i.counted - expected);
  const size = Math.abs(difference);
  const verdict: Verdict = size <= policy.cashTolerance ? 'post' : size <= policy.cashGmLimit ? 'exception' : 'owner';
  return { expected, difference, verdict };
}

export function checkPayment(amount: Kobo, owed: Kobo): { ok: boolean; detail?: string } {
  if (amount <= 0) return { ok: false, detail: 'A payment must be more than zero' };
  if (amount > owed)
    return { ok: false, detail: `${f(owed)} is owed; paying ${f(amount)} needs the owner to authorise an advance` };
  return { ok: true };
}
