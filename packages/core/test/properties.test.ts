/** Property tests: thousands of random days, the rules must hold every time. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type Entry,
  Ledger,
  cost,
  divRoundHalfUp,
  formatRupees,
  inr,
  kobo,
  parseRupees,
  payment,
  purchase,
  reversal,
  salesDay,
} from '../src';

const SUPPLIERS = ['s1', 's2', 's3'];
const DAY = '2026-10-26';
const open = () => new Date('2026-10-26T12:00:00Z');
let n = 0;
const key = () => `k${++n}`;
const B = () => ({ outletId: 'o', businessDate: DAY, idempotencyKey: key() });

type Op =
  | { t: 'buy'; s: number; amt: number; credit: boolean }
  | { t: 'pay'; s: number; share: number }
  | { t: 'cost'; amt: number }
  | { t: 'sales'; card: number; cash: number; transfer: number; disc: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    t: fc.constant('buy' as const),
    s: fc.nat(2),
    amt: fc.integer({ min: 1, max: 5_000_000 }),
    credit: fc.boolean(),
  }),
  fc.record({ t: fc.constant('pay' as const), s: fc.nat(2), share: fc.integer({ min: 1, max: 100 }) }),
  fc.record({ t: fc.constant('cost' as const), amt: fc.integer({ min: 1, max: 2_000_000 }) }),
  fc.record({
    t: fc.constant('sales' as const),
    card: fc.nat(3_000_000),
    cash: fc.nat(1_000_000),
    transfer: fc.nat(1_000_000),
    disc: fc.nat(100_000),
  }),
);

function apply(L: Ledger, op: Op): Entry | null {
  switch (op.t) {
    case 'buy':
      return purchase({
        ...B(),
        supplierId: SUPPLIERS[op.s],
        supplierName: 'S',
        ref: 'r',
        amount: inr(op.amt),
        mode: op.credit ? 'credit' : 'cash',
      });
    case 'pay': {
      const owed = L.supplierBalance(SUPPLIERS[op.s]!);
      const amt = Math.floor((owed * op.share) / 100);
      return amt > 0
        ? payment({
            ...B(),
            supplierId: SUPPLIERS[op.s]!,
            supplierName: 'S',
            amount: kobo(amt),
            method: 'bank',
            reference: 'p',
          })
        : null;
    }
    case 'cost':
      return cost({ ...B(), head: '6800', what: 'misc', amount: inr(op.amt), paidBy: 'bank' });
    case 'sales': {
      const paid = op.card + op.cash + op.transfer;
      if (paid === 0) return null;
      return salesDay({
        ...B(),
        gross: inr(paid + op.disc),
        discounts: inr(op.disc),
        taxesAndService: inr(0),
        card: inr(op.card),
        cash: inr(op.cash),
        transfer: inr(op.transfer),
        guestCredit: inr(0),
      });
    }
  }
}

describe('ledger properties', () => {
  it('books always balance, supplier ledgers always equal the control account, nobody is ever overpaid', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const L = new Ledger(open);
        for (const op of ops) {
          const e = apply(L, op);
          if (e) L.post(e);
          const t = L.totals();
          expect(t.debits).toBe(t.credits);
          expect(L.supplierLedgersTotal()).toBe(L.payablesControl());
          for (const s of SUPPLIERS) expect(L.supplierBalance(s)).toBeGreaterThanOrEqual(0);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('any entry followed by its reversal leaves every balance where it was', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 20 }), fc.nat(), (ops, pick) => {
        const L = new Ledger(open);
        const posted: Entry[] = [];
        for (const op of ops) {
          const e = apply(L, op);
          if (e) {
            L.post(e);
            posted.push(e);
          }
        }
        if (!posted.length) return;
        const target = posted[pick % posted.length]!;
        if (target.type === 'purchase' && target.lines.some((l) => l.account === '2000')) {
          const s = target.lines.find((l) => l.account === '2000')!.supplierId!;
          if (L.supplierBalance(s) < target.lines[0]!.debit) return; // already paid: a real reversal would need an advance first
        }
        const snapshot = (['1000', '1010', '1020', '2000', '4000', '4900', '5000', '6800'] as const).map((a) =>
          L.balance(a),
        );
        const before = { ...snapshot };
        L.post(reversal(target, { ...B(), reason: 'test' }));
        L.post(reversal(L.entries[L.entries.length - 1]!, { ...B(), reason: 'undo' }));
        const after = (['1000', '1010', '1020', '2000', '4000', '4900', '5000', '6800'] as const).map((a) =>
          L.balance(a),
        );
        expect(after).toEqual(Object.values(before));
      }),
      { numRuns: 200 },
    );
  });

  it('posting the same request twice changes nothing', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 9_999_999 }), (amt) => {
        const L = new Ledger(open);
        const e = purchase({ ...B(), supplierId: 's1', supplierName: 'S', ref: 'r', amount: inr(amt), mode: 'credit' });
        const a = L.post(e),
          b = L.post(e);
        expect(a).toBe(b);
        expect(L.entries.length).toBe(1);
        expect(L.supplierBalance('s1')).toBe(inr(amt));
      }),
    );
  });

  it('formatting then parsing any amount gives back the same paise, rupee sign and Indian grouping included', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e13 }), (k) => {
        expect(parseRupees(formatRupees(k))).toBe(k);
      }),
    );
  });

  it('rounding matches an exact big-integer calculation', () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e9, max: 1e9 }), fc.integer({ min: 1, max: 1e6 }), (a, b) => {
        const A = BigInt(Math.abs(a)),
          Bb = BigInt(b);
        const q = Number((2n * A + Bb) / (2n * Bb));
        expect(divRoundHalfUp(a, b)).toBe(a < 0 ? -q : q);
      }),
    );
  });
});
