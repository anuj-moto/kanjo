import { describe, expect, it } from 'vitest';
import {
  assertBalanced,
  cashCount,
  cost,
  inr,
  opening,
  overEstimate,
  payment,
  purchase,
  reversal,
  salesDay,
  settlement,
  staffRepayment,
  sum,
  kobo,
  DEFAULT_POLICY,
} from '../src';

const B = { outletId: 'outlet-1', businessDate: '2026-10-26' };
const net = (lines: { debit: number; credit: number }[]) => lines.reduce((t, l) => t + l.debit - l.credit, 0);

describe('posting rules', () => {
  it('a credit purchase raises purchases and what is owed to that supplier', () => {
    const e = purchase({
      ...B,
      idempotencyKey: 'p1',
      supplierId: 'veg',
      supplierName: 'Fresh Farm Vegetables',
      ref: 'INV-4471',
      amount: inr(7_520),
      mode: 'credit',
    });
    expect(e.lines).toEqual([
      { account: '5000', debit: inr(7_520), credit: 0 },
      { account: '2000', debit: 0, credit: inr(7_520), supplierId: 'veg' },
    ]);
    expect(e.memo).toBe('Purchase bill, Fresh Farm Vegetables INV-4471');
  });
  it('purchases never book to inventory (the cause of the 100% margin in the old app)', () => {
    const e = purchase({
      ...B,
      idempotencyKey: 'p2',
      supplierName: 'Bandra supermarket',
      ref: '',
      amount: inr(2_350),
      mode: 'cash',
    });
    expect(e.lines.map((l) => l.account)).toEqual(['5000', '1000']);
    expect(e.lines.some((l) => l.account === '1200')).toBe(false);
  });
  it('a credit purchase without a supplier is refused', () => {
    expect(() =>
      purchase({ ...B, idempotencyKey: 'p3', supplierName: '?', ref: '', amount: inr(1), mode: 'credit' }),
    ).toThrow(/needs a supplier/);
  });
  it('a sales day balances and refuses a split that does not equal net sales', () => {
    const s = salesDay({
      ...B,
      idempotencyKey: 's1',
      gross: inr(1_65_000),
      discounts: inr(3_300),
      taxesAndService: inr(0),
      card: inr(52_200),
      cash: inr(26_500),
      transfer: inr(78_000),
      guestCredit: inr(5_000),
    });
    expect(net(s.lines)).toBe(0);
    expect(() =>
      salesDay({
        ...B,
        idempotencyKey: 's2',
        gross: inr(100),
        discounts: inr(0),
        taxesAndService: inr(0),
        card: inr(60),
        cash: inr(30),
        transfer: inr(0),
        guestCredit: inr(0),
      }),
    ).toThrow(/split/);
  });
  it('GST, VAT and service charge inside gross go to GST and VAT payable', () => {
    const s = salesDay({
      ...B,
      idempotencyKey: 's3',
      gross: inr(1_000),
      discounts: inr(0),
      taxesAndService: inr(50),
      card: inr(1_000),
      cash: inr(0),
      transfer: inr(0),
      guestCredit: inr(0),
    });
    expect(s.lines.find((l) => l.account === '2300')?.credit).toBe(inr(50));
    expect(s.lines.find((l) => l.account === '4000')?.credit).toBe(inr(950));
  });
  // A floor outlet's day from its paid bills (the Saturday in supabase test 32): dishes ₹2,640, service charge ₹240, GST
  // ₹132, ₹240 off, and ₹80 of tips on top of the bills, inside the card and cash totals.
  const FLOOR = {
    gross: kobo(301_200),
    discounts: kobo(24_000),
    taxesAndService: kobo(13_200),
    service: kobo(24_000),
    tips: kobo(8_000),
    card: kobo(156_150),
    cash: kobo(89_750),
    transfer: kobo(39_300),
    guestCredit: kobo(0),
  };
  it('a floor outlet’s day posts dishes to sales, GST to 2300, service charge to its own income and tips to what staff are owed', () => {
    const s = salesDay({ ...B, idempotencyKey: 'f1', ...FLOOR });
    expect(s.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ['1010', 156_150, 0],
      ['1000', 89_750, 0],
      ['1020', 39_300, 0],
      ['4900', 24_000, 0],
      ['4000', 0, 264_000],
      ['2300', 0, 13_200],
      ['4100', 0, 24_000],
      ['2400', 0, 8_000],
    ]);
    expect(sum(s.lines.map((l) => l.debit))).toBe(FLOOR.gross + FLOOR.tips);
    expect(net(s.lines)).toBe(0);
    expect(s.type).toBe('sales');
  });
  it('tips are paid on top of the bills: the split must include them', () => {
    expect(() => salesDay({ ...B, idempotencyKey: 'f2', ...FLOOR, tips: kobo(0) })).toThrow(/split/);
    expect(() => salesDay({ ...B, idempotencyKey: 'f3', ...FLOOR, card: kobo(156_150 - 8_000) })).toThrow(
      /split .* plus tips/,
    );
    expect(() =>
      salesDay({ ...B, idempotencyKey: 'f4', ...FLOOR, tips: kobo(-100), card: kobo(156_150 - 8_100) }),
    ).toThrow(/negative/);
    expect(() => salesDay({ ...B, idempotencyKey: 'f5', ...FLOOR, service: kobo(-100) })).toThrow(/negative/);
  });
  it('GST and service charge together can’t be more than gross', () => {
    expect(() => salesDay({ ...B, idempotencyKey: 'f6', ...FLOOR, service: kobo(301_200 - 13_200 + 1) })).toThrow(
      /between zero and gross/,
    );
  });
  it('a POS report’s day (no service charge apart, no tips) posts exactly as before', () => {
    const pos = {
      gross: inr(1_000),
      discounts: inr(0),
      taxesAndService: inr(50),
      card: inr(1_000),
      cash: inr(0),
      transfer: inr(0),
      guestCredit: inr(0),
    };
    const before = salesDay({ ...B, idempotencyKey: 's4', ...pos });
    expect(salesDay({ ...B, idempotencyKey: 's4', ...pos, service: kobo(0), tips: kobo(0) })).toEqual(before);
    expect(before.lines.map((l) => l.account)).toEqual(['1010', '4000', '2300']);
    expect(before.lines.some((l) => l.account === '4100' || l.account === '2400')).toBe(false);
  });
  it('a card settlement must equal card sales less fees', () => {
    const t = settlement({
      ...B,
      idempotencyKey: 't1',
      cardSales: inr(52_200),
      received: inr(51_678),
      fees: inr(522),
      reference: 'CS-1026',
    });
    expect(net(t.lines)).toBe(0);
    expect(t.memo).toBe('Card settlement, CS-1026');
    expect(t.lines.map((l) => l.account)).toEqual(['1020', '6700', '1010']);
    expect(() =>
      settlement({
        ...B,
        idempotencyKey: 't2',
        cardSales: inr(100),
        received: inr(90),
        fees: inr(5),
        reference: 'CS-2',
      }),
    ).toThrow();
  });
  it('a cash shortage goes to cash over/short; an exact count posts nothing', () => {
    const e = cashCount({ ...B, idempotencyKey: 'c1', expected: inr(74_150), counted: inr(73_950) })!;
    expect(e.lines).toEqual([
      { account: '6900', debit: inr(200), credit: 0 },
      { account: '1000', debit: 0, credit: inr(200) },
    ]);
    expect(cashCount({ ...B, idempotencyKey: 'c2', expected: inr(10), counted: inr(10) })).toBeNull();
  });
  it('a reversal mirrors the original exactly and needs a reason', () => {
    const p = payment({
      ...B,
      idempotencyKey: 'pay1',
      supplierId: 'fish',
      supplierName: 'Konkan Coast Seafood',
      amount: inr(28_000),
      method: 'bank',
      reference: 'NEFT-88',
    });
    expect(p.memo).toBe('Payment to Konkan Coast Seafood, NEFT-88');
    const r = reversal(p, { ...B, idempotencyKey: 'rev1', reason: 'wrong supplier' });
    expect(r.reverses).toBe('pay1');
    expect(sum([...p.lines, ...r.lines].map((l) => kobo(l.debit - l.credit)))).toBe(0);
    expect(() => reversal(p, { ...B, idempotencyKey: 'rev2', reason: ' ' })).toThrow(/reason/);
  });
  it('opening balances balance against retained earnings', () => {
    const o = opening({
      ...B,
      idempotencyKey: 'o1',
      cash: inr(50_000),
      bank: inr(6_50_000),
      suppliers: [{ id: 'veg', amount: inr(18_600) }],
    });
    expect(net(o.lines)).toBe(0);
  });
  it('the shared guard refuses unbalanced, two-sided and supplier-less lines', () => {
    const base = { ...B, type: 'adjustment' as const, memo: 'test', idempotencyKey: 'x', ruleVersion: 't' };
    expect(() =>
      assertBalanced({
        ...base,
        lines: [
          { account: '1000', debit: inr(1), credit: 0 as never },
          { account: '6800', debit: 0 as never, credit: inr(2) },
        ],
      }),
    ).toThrow(/do not equal/);
    expect(() =>
      assertBalanced({
        ...base,
        lines: [
          { account: '1000', debit: inr(1), credit: inr(1) },
          { account: '6800', debit: inr(1), credit: 0 as never },
        ],
      }),
    ).toThrow(/not both/);
    expect(() =>
      assertBalanced({
        ...base,
        lines: [
          { account: '2000', debit: inr(1), credit: 0 as never },
          { account: '1020', debit: 0 as never, credit: inr(1) },
        ],
      }),
    ).toThrow(/needs a supplier/);
    expect(() =>
      cost({ ...B, idempotencyKey: 'k', head: '6100', what: 'Generator diesel', amount: inr(0), paidBy: 'bank' }),
    ).toThrow(/more than zero/);
  });
  it("a spend from someone's own pocket is owed to staff, and paying it back clears what is owed", () => {
    const spent = cost({
      ...B,
      idempotencyKey: 'cost:9',
      head: '6800',
      what: 'Cleaning cloths',
      amount: inr(640),
      paidBy: 'staff',
    });
    expect(spent.lines).toEqual([
      { account: '6800', debit: inr(640), credit: 0 },
      { account: '2210', debit: 0, credit: inr(640) },
    ]);
    const back = staffRepayment({
      ...B,
      idempotencyKey: 'repay:9',
      what: 'Cleaning cloths',
      person: 'Ravi',
      amount: inr(640),
      paidFrom: 'cash',
    });
    expect(back.type).toBe('payment');
    expect(back.lines).toEqual([
      { account: '2210', debit: inr(640), credit: 0 },
      { account: '1000', debit: 0, credit: inr(640) },
    ]);
    expect(
      staffRepayment({ ...B, idempotencyKey: 'r', what: 'x', person: 'Ravi', amount: inr(1), paidFrom: 'bank' })
        .lines[1]!.account,
    ).toBe('1020');
    expect(() =>
      staffRepayment({ ...B, idempotencyKey: 'r', what: 'x', person: 'Ravi', amount: inr(0), paidFrom: 'cash' }),
    ).toThrow(/more than zero/);
  });
  it('the major amount starts at 5,000 rupees, and an actual more than 20% over its estimate goes to the owner', () => {
    expect(DEFAULT_POLICY.majorAmount).toBe(inr(5_000));
    expect(overEstimate(inr(1_200), inr(1_000))).toBe(false);
    expect(overEstimate(kobo(inr(1_200) + 1), inr(1_000))).toBe(true);
    expect(overEstimate(inr(9_000), null)).toBe(false);
  });
});
