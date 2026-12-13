import { describe, expect, it } from 'vitest';
import { advance, applyAdvance, inr, parseCostLine, proposeHead } from '../src';

describe('a cost typed as one line', () => {
  it('finds the amount, how it was paid and the head', () => {
    expect(parseCostLine('diesel 4800 bank')).toEqual({
      what: 'Diesel',
      amount: inr(4_800),
      head: '6100',
      paidBy: 'bank',
      problem: null,
    });
    expect(parseCostLine('Paid the plumber ₹3,500 cash')).toMatchObject({
      amount: inr(3_500),
      head: '6300',
      paidBy: 'cash',
      problem: null,
    });
    expect(parseCostLine('October rent 2,50,000 owed')).toMatchObject({
      amount: inr(2_50_000),
      head: '6400',
      paidBy: 'accrued',
    });
    expect(parseCostLine('wifi bill Rs. 1,180 upi')).toMatchObject({
      amount: inr(1_180),
      head: '6800',
      paidBy: 'bank',
    });
  });
  it('knows the words people use in India for getting about, and not the old ones', () => {
    expect(proposeHead('ola to the wholesale market')).toBe('6600');
    expect(proposeHead('auto rickshaw for the vegetables')).toBe('6600');
    expect(proposeHead('uber for the late staff')).toBe('6600');
    for (const old of ['okada to the market', 'keke for the drinks', 'nepa bill']) expect(proposeHead(old)).toBeNull();
  });
  it('asks rather than guesses', () => {
    expect(parseCostLine('diesel for the generator').problem).toBe('Add the amount, like 4800.');
    expect(parseCostLine('2 cans of diesel 4800').problem).toBe(
      'There are 2 figures in the line. Keep one amount, and put other numbers in words.',
    );
    expect(proposeHead('diesel for the generator repair')).toBeNull(); // fuel or repairs: the person picks
    expect(parseCostLine('something 1000').head).toBeNull();
  });
});

describe('supplier advances', () => {
  it('an advance waits on its own account until it is set against a bill', () => {
    const base = { outletId: 'o', businessDate: '2026-11-02', supplierId: 's', supplierName: 'Konkan Coast Seafood' };
    const paid = advance({ ...base, idempotencyKey: 'adv:1', amount: inr(10_000), reference: 'NEFT-1' });
    expect(paid.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ['1400', inr(10_000), 0],
      ['1020', 0, inr(10_000)],
    ]);
    expect(paid.memo).toBe('Advance to Konkan Coast Seafood, NEFT-1');
    expect(
      applyAdvance({ ...base, idempotencyKey: 'adv:1:bill:9', amount: inr(6_000), ref: 'KCS-2310' }).lines.map((l) => [
        l.account,
        l.debit,
        l.credit,
        l.supplierId,
      ]),
    ).toEqual([
      ['2000', inr(6_000), 0, 's'],
      ['1400', 0, inr(6_000), 's'],
    ]);
  });
});
