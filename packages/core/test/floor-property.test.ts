/**
 * Property tests for a floor outlet's night: thousands of random day summaries, shaped as the database's
 * tables_day_summary returns them, go through the same two pieces of core the close uses (salesDay for the sales entry,
 * closeGates for the close screen's gates). The summaries are inputs: no bill is worked out here (bill maths lives in
 * SQL only). The one rule a real summary always keeps is built in: the guests paid gross − discounts + tips, split
 * across card, cash and transfer (UPI), with gross = dishes + service charge + CGST + SGST.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type CloseState,
  type Entry,
  type Gate,
  DEFAULT_POLICY,
  assertBalanced,
  cashVerdict,
  closeGates,
  formatRupees,
  kobo,
  readGross,
  salesDay,
} from '../src';

const DAY = '2026-12-06';

/** A floor outlet's day from its paid bills, with the keys tables_day_summary answers. */
interface Summary {
  bills: number;
  covers: number;
  dishes: number;
  discounts: number;
  service: number;
  cgst: number;
  sgst: number;
  taxes: number;
  gross: number;
  tips: number;
  card: number;
  cash: number;
  transfer: number;
}

/** Zero often enough that days without a service charge, without tips or without discounts are well covered. */
const sometimesZero = (max: number) =>
  fc.oneof({ weight: 1, arbitrary: fc.constant(0) }, { weight: 3, arbitrary: fc.integer({ min: 1, max }) });

/**
 * A random day: dishes of up to ₹5,00,000, then everything else within what a real day can hold. `service: false` or
 * `tips: false` makes a day without a service charge or without tips.
 */
const daySummary = (o: { service?: boolean; tips?: boolean } = {}): fc.Arbitrary<Summary> =>
  fc
    .record({
      bills: fc.integer({ min: 1, max: 250 }),
      covers: fc.integer({ min: 1, max: 900 }),
      dishes: fc.integer({ min: 1, max: 50_000_000 }),
    })
    .chain((d) =>
      fc
        .record({
          discounts: sometimesZero(d.dishes),
          service: o.service === false ? fc.constant(0) : sometimesZero(Math.max(1, Math.floor(d.dishes / 5))),
          half: sometimesZero(Math.max(1, Math.floor(d.dishes / 10))), // CGST and SGST are each half the GST: equal on every bill, so in the sum
          tips: o.tips === false ? fc.constant(0) : sometimesZero(2_000_000),
        })
        .chain((x) => {
          const taxes = 2 * x.half;
          const gross = d.dishes + x.service + taxes;
          const paid = gross - x.discounts + x.tips;
          return fc
            .tuple(fc.integer({ min: 0, max: paid }), fc.integer({ min: 0, max: paid }))
            .map(([a, b]): Summary => {
              const [lo, hi] = a <= b ? [a, b] : [b, a];
              return {
                bills: d.bills,
                covers: d.covers,
                dishes: d.dishes,
                discounts: x.discounts,
                service: x.service,
                cgst: x.half,
                sgst: x.half,
                taxes,
                gross,
                tips: x.tips,
                card: lo,
                cash: hi - lo,
                transfer: paid - hi,
              };
            });
        }),
    );
const summaryArb = daySummary();

/** The sales entry exactly as server/close.ts builds it at the close, from the report build_tables_report copied from the summary. */
const entryOf = (
  s: Pick<
    Summary,
    'gross' | 'discounts' | 'taxes' | 'cgst' | 'sgst' | 'card' | 'cash' | 'transfer' | 'service' | 'tips'
  >,
): Entry =>
  salesDay({
    outletId: 'o',
    businessDate: DAY,
    idempotencyKey: `sales:o:${DAY}`,
    gross: kobo(s.gross),
    discounts: kobo(s.discounts),
    taxesAndService: kobo(s.taxes),
    card: kobo(s.card),
    cash: kobo(s.cash),
    transfer: kobo(s.transfer),
    guestCredit: kobo(0),
    service: kobo(s.service),
    tips: kobo(s.tips),
    // A floor outlet's transfers are all UPI (its bills take card, cash or UPI); its taxes are CGST and SGST.
    cgst: kobo(s.cgst),
    sgst: kobo(s.sgst),
    vat: kobo(0),
    upi: kobo(s.transfer),
  });

const credit = (e: Entry, account: string) =>
  e.lines.filter((l) => l.account === account).reduce((t, l) => t + l.credit, 0);
const debit = (e: Entry, account: string) =>
  e.lines.filter((l) => l.account === account).reduce((t, l) => t + l.debit, 0);
const has = (e: Entry, account: string) => e.lines.some((l) => l.account === account);

/** The close screen's state for this day, as server/close.ts builds it: everything in order unless `over` says otherwise. */
const stateOf = (s: Summary, over: Partial<CloseState> = {}): CloseState => ({
  report: {
    gross: kobo(s.gross),
    discounts: kobo(s.discounts),
    taxesAndService: kobo(s.taxes),
    covers: s.covers,
    bills: s.bills,
    card: kobo(s.card),
    cash: kobo(s.cash),
    transfer: kobo(s.transfer),
    guestCredit: kobo(0),
    service: kobo(s.service),
    tips: kobo(s.tips),
    cgst: kobo(s.cgst),
    sgst: kobo(s.sgst),
    vat: kobo(0),
    upi: kobo(s.transfer),
  },
  voidsUnexplained: 0,
  slipTotal: kobo(s.card),
  counted: true,
  cashDifference: 0,
  cashNote: false,
  cashApproved: false,
  openExceptions: 0,
  deliveriesOpen: 0,
  tables: { open: 0, stale: false },
  ...over,
});
const failing = (gates: Gate[]) => gates.filter((g) => !g.ok).map((g) => g.key);
const gate = (gates: Gate[], key: Gate['key']) => gates.find((g) => g.key === key)!;

describe("a floor outlet's night, from random day summaries", () => {
  it("the sales entry always balances, and its lines are the summary's: 4000, 2310, 2320, 4100, 2400 and the payment accounts", () => {
    fc.assert(
      fc.property(summaryArb, (s) => {
        const e = entryOf(s);
        expect(() => assertBalanced(e)).not.toThrow();
        const dr = e.lines.reduce((t, l) => t + l.debit, 0),
          cr = e.lines.reduce((t, l) => t + l.credit, 0);
        expect(dr).toBe(cr);
        for (const l of e.lines) expect(l.debit > 0 !== l.credit > 0).toBe(true);
        expect(new Set(e.lines.map((l) => l.account)).size).toBe(e.lines.length); // one line per account

        // Credits: the dishes to sales (gross less GST less service), CGST to 2310 and SGST to 2320 (never 2300), service
        // charge to 4100, tips owed to 2400.
        expect(credit(e, '4000')).toBe(s.gross - s.taxes - s.service);
        expect(credit(e, '4000')).toBe(s.dishes);
        expect(credit(e, '2310')).toBe(s.cgst);
        expect(credit(e, '2320')).toBe(s.sgst);
        expect(has(e, '2310')).toBe(s.cgst > 0);
        expect(has(e, '2300')).toBe(false);
        expect(credit(e, '4100')).toBe(s.service);
        expect(has(e, '4100')).toBe(s.service > 0);
        expect(credit(e, '2400')).toBe(s.tips);
        expect(has(e, '2400')).toBe(s.tips > 0);

        // Debits: card (tips on cards included) to 1010, cash to 1000, UPI to 1015 UPI clearing, discounts to 4900.
        expect(debit(e, '1010')).toBe(s.card);
        expect(debit(e, '1000')).toBe(s.cash);
        expect(debit(e, '1015')).toBe(s.transfer);
        expect(has(e, '1020')).toBe(false);
        expect(debit(e, '4900')).toBe(s.discounts);
        for (const [account, amount] of [
          ['1010', s.card],
          ['1000', s.cash],
          ['1015', s.transfer],
          ['4900', s.discounts],
        ] as const) {
          expect(has(e, account)).toBe(amount > 0);
        }
        expect(has(e, '1100')).toBe(false); // a floor outlet has no guest credit

        // What came in, less the tips owed on, is what the guests paid for their bills.
        expect(debit(e, '1010') + debit(e, '1000') + debit(e, '1015') - credit(e, '2400')).toBe(s.gross - s.discounts);
        expect(e.type).toBe('sales');
        expect(e.businessDate).toBe(DAY);
      }),
      { numRuns: 2000 },
    );
  });

  it('a day with no service charge and no tips posts exactly as a POS report would (no 4100, no 2400)', () => {
    fc.assert(
      fc.property(daySummary({ service: false, tips: false }), (s) => {
        const floor = entryOf(s);
        const pos = salesDay({
          outletId: 'o',
          businessDate: DAY,
          idempotencyKey: `sales:o:${DAY}`,
          gross: kobo(s.gross),
          discounts: kobo(s.discounts),
          taxesAndService: kobo(s.taxes),
          card: kobo(s.card),
          cash: kobo(s.cash),
          transfer: kobo(s.transfer),
          guestCredit: kobo(0),
          cgst: kobo(s.cgst),
          sgst: kobo(s.sgst),
          vat: kobo(0),
          upi: kobo(s.transfer),
        });
        expect(floor.lines).toEqual(pos.lines);
        expect(has(floor, '4100') || has(floor, '2400')).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it('every gate passes when the bills are all in, every table is paid, the slip matches the card and the count matches the till', () => {
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s));
        expect(failing(gates)).toEqual([]);
        expect(gates.map((g) => g.key)).toEqual([
          'report',
          'tables',
          'fresh',
          'split',
          'slip',
          'voids',
          'cash',
          'exceptions',
          'deliveries',
        ]);
        expect(gate(gates, 'report').label).toBe('Sales report built from the bills');
        expect(gate(gates, 'slip').label).toBe('Card slip matches the card paid on the bills');
        expect(gate(gates, 'split').label).toBe(
          s.tips > 0 ? 'Payments add up to the bills and tips' : 'Payments add up to the bills',
        );
        // A report built from the bills is in the including-tax form with no round-off: read exactly as it is.
        expect(readGross(stateOf(s).report!)).toEqual({ reading: 'with_tax', gross: s.gross, roundOff: 0 });
      }),
      { numRuns: 2000 },
    );
  });

  it('a card slip that differs from the card on the bills (card tips included) stops the close, and only that gate', () => {
    fc.assert(
      fc.property(
        summaryArb,
        fc.integer({ min: -5_000_000, max: 5_000_000 }).filter((d) => d !== 0),
        (s, off) => {
          fc.pre(s.card + off >= 0);
          const gates = closeGates(stateOf(s, { slipTotal: kobo(s.card + off) }));
          expect(failing(gates)).toEqual(['slip']);
          expect(gate(gates, 'slip').detail).toBe(
            `Slip ${formatRupees(s.card + off)}, card on the bills ${formatRupees(s.card)}`,
          );
        },
      ),
      { numRuns: 1000 },
    );
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s, { slipTotal: null }));
        expect(failing(gates)).toEqual(['slip']);
        expect(gate(gates, 'slip').detail).toBe('Type the card slip total');
      }),
      { numRuns: 200 },
    );
  });

  it("a cash difference passes within the tolerance, needs a note up to the GM's limit, and the owner's approval beyond it", () => {
    const { cashTolerance, cashGmLimit } = DEFAULT_POLICY;
    // The owner approves only once the GM has explained the difference (approve_cash refuses before a note).
    const notes = fc.constantFrom(
      { note: false, approved: false },
      { note: true, approved: false },
      { note: true, approved: true },
    );
    fc.assert(
      fc.property(summaryArb, fc.integer({ min: -1_000_000, max: 1_000_000 }), notes, (s, diff, { note, approved }) => {
        const gates = closeGates(stateOf(s, { cashDifference: diff, cashNote: note, cashApproved: approved }));
        const size = Math.abs(diff);
        const verdict = cashVerdict(diff);
        expect(verdict).toBe(size <= cashTolerance ? 'ok' : size <= cashGmLimit ? 'explain' : 'owner');
        const cash = gate(gates, 'cash');
        const ok = verdict === 'ok' || (verdict === 'explain' && note) || (verdict === 'owner' && note && approved);
        expect(cash.ok).toBe(ok);
        expect(failing(gates)).toEqual(ok ? [] : ['cash']);
        // The explanation comes first, at either size; the owner's approval only once it is given.
        if (!ok)
          expect(cash.detail).toBe(!note ? 'Explain the difference' : 'The owner approves a difference this size');
      }),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s, { counted: false, cashDifference: null }));
        expect(failing(gates)).toEqual(['cash']);
        expect(gate(gates, 'cash').detail).toBe('Count the cash');
      }),
      { numRuns: 200 },
    );
  });

  it('a table still open, or a bill paid since the report was built, stops the close with its own gate', () => {
    fc.assert(
      fc.property(summaryArb, fc.integer({ min: 1, max: 40 }), (s, open) => {
        const gates = closeGates(stateOf(s, { tables: { open, stale: false } }));
        expect(failing(gates)).toEqual(['tables']);
        expect(gate(gates, 'tables').detail).toBe(`${open} still open`);
      }),
      { numRuns: 500 },
    );
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s, { tables: { open: 0, stale: true } }));
        expect(failing(gates)).toEqual(['fresh']);
        expect(gate(gates, 'fresh').detail).toBe('Build the report again');
      }),
      { numRuns: 500 },
    );
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s, { report: null, slipTotal: null, tables: { open: 0, stale: false } }));
        expect(failing(gates)).toEqual(expect.arrayContaining(['report', 'fresh', 'split', 'slip']));
        expect(failing(gates)).not.toContain('tables');
      }),
      { numRuns: 200 },
    );
  });

  it("payments that don't add up to the bills and tips stop the close, and the books refuse the same figures", () => {
    fc.assert(
      fc.property(summaryArb, fc.integer({ min: -5_000_000, max: 5_000_000 }), (s, off) => {
        const round = DEFAULT_POLICY.lineRounding;
        // Neither reading may fit: not within the round-off, and not the "gross before tax" gap either.
        fc.pre(Math.abs(off) > round && Math.abs(off - s.taxes - s.service) > round && s.cash + off >= 0);
        const wrong = { ...s, cash: s.cash + off };
        const gates = closeGates(stateOf(wrong));
        expect(failing(gates)).toEqual(['split']);
        expect(gate(gates, 'split').detail).toContain(`bills ${formatRupees(s.gross - s.discounts)}`);
        if (s.tips > 0) expect(gate(gates, 'split').detail).toContain(`tips ${formatRupees(s.tips)}`);
        expect(() => entryOf(wrong)).toThrow(/does not equal gross minus discounts/);
      }),
      { numRuns: 1000 },
    );
  });

  it('whenever the gates say the payments add up, the sales entry posts', () => {
    fc.assert(
      fc.property(summaryArb, (s) => {
        const gates = closeGates(stateOf(s));
        expect(gate(gates, 'split').ok).toBe(true);
        expect(() => entryOf(s)).not.toThrow();
      }),
      { numRuns: 1000 },
    );
  });
});
