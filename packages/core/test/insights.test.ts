import { describe, expect, it } from 'vitest';
import {
  cashFlow,
  compare,
  figures,
  grainFor,
  growth,
  periods,
  previousRange,
  rangeFor,
  spendSeries,
  weekStart,
  type LedgerDay,
  type PosDay,
} from '../src';

const L = (
  day: string,
  entry_type: string,
  account_code: string,
  debit_kobo: number,
  credit_kobo: number,
): LedgerDay => ({ day, entry_type, account_code, debit_kobo, credit_kobo });
// A sales day: ₹39,12,000 gross, ₹96,000 discounts; cash, transfer, card and guest credit as the POS split it.
const SALES = [
  L('2026-10-26', 'sales', '1000', 64000000, 0),
  L('2026-10-26', 'sales', '1020', 71600000, 0),
  L('2026-10-26', 'sales', '1010', 241000000, 0),
  L('2026-10-26', 'sales', '1100', 5000000, 0),
  L('2026-10-26', 'sales', '4900', 9600000, 0),
  L('2026-10-26', 'sales', '4000', 0, 391200000),
];
const PURCHASES = [
  L('2026-10-26', 'purchase', '5000', 31720000, 0),
  L('2026-10-26', 'purchase', '2000', 0, 27490000),
  L('2026-10-26', 'purchase', '1000', 0, 4230000),
];
const DIESEL = [L('2026-10-26', 'cost', '6100', 48000000, 0), L('2026-10-26', 'cost', '1020', 0, 48000000)];
const SETTLE = [
  L('2026-10-27', 'settlement', '1020', 239795000, 0),
  L('2026-10-27', 'settlement', '6700', 1205000, 0),
  L('2026-10-27', 'settlement', '1010', 0, 241000000),
];
const BANKING = [L('2026-10-27', 'banking', '1020', 50000000, 0), L('2026-10-27', 'banking', '1000', 0, 50000000)];
const PAYMENT = [L('2026-11-02', 'payment', '2000', 59600000, 0), L('2026-11-02', 'payment', '1020', 0, 59600000)];
const ALL = [...SALES, ...PURCHASES, ...DIESEL, ...SETTLE, ...BANKING, ...PAYMENT];

describe('periods', () => {
  it('runs weeks from Monday and cuts the first and last to the range', () => {
    expect(weekStart('2026-10-29')).toBe('2026-10-26');
    const w = periods('2026-10-28', '2026-11-10', 'week');
    expect(w.map((p) => [p.from, p.to])).toEqual([
      ['2026-10-28', '2026-11-01'],
      ['2026-11-02', '2026-11-08'],
      ['2026-11-09', '2026-11-10'],
    ]);
    expect(w[0]!.key).toBe('2026-10-26');
    expect(w.map((p) => p.partial)).toEqual([true, false, true]);
    expect(w[2]!.label).toBe('9 Nov to 10 Nov (so far)');
  });
  it('runs months to their last day, December into January included', () => {
    expect(periods('2026-11-15', '2027-01-31', 'month').map((p) => [p.from, p.to, p.label])).toEqual([
      ['2026-11-15', '2026-11-30', 'Nov 2026'],
      ['2026-12-01', '2026-12-31', 'Dec 2026'],
      ['2027-01-01', '2027-01-31', 'Jan 2027'],
    ]);
  });
  it('picks days, weeks or months by the length of the range', () => {
    expect(grainFor('2026-10-01', '2026-10-31')).toBe('day');
    expect(grainFor('2026-08-01', '2026-10-31')).toBe('week');
    expect(grainFor('2025-11-01', '2026-10-31')).toBe('month');
  });
  it('turns the screen choices into ranges, and finds what each is compared with', () => {
    expect(rangeFor('4w', '2026-10-29')).toMatchObject({ from: '2026-10-02', to: '2026-10-29', grain: 'day' });
    expect(rangeFor('12m', '2026-10-29')).toMatchObject({ from: '2025-11-01', grain: 'month' });
    expect(rangeFor('12m', '2026-12-05')).toMatchObject({ from: '2026-01-01' });
    expect(rangeFor('ytd', '2026-10-29')).toMatchObject({ from: '2026-01-01', grain: 'month' });
    expect(rangeFor('custom', '2026-10-29', { from: '2026-09-01', to: '2026-09-30' })).toMatchObject({ grain: 'day' });
    expect(previousRange(rangeFor('4w', '2026-10-29'))).toMatchObject({ from: '2026-09-04', to: '2026-10-01' });
    expect(previousRange(rangeFor('ytd', '2026-10-29'))).toMatchObject({ from: '2025-01-01', to: '2025-10-29' });
  });
});

describe('growth', () => {
  it('counts net sales after discounts and before taxes, and profit after purchases and costs', () => {
    const f = figures(ALL, []);
    expect(f.netSales).toBe(381600000); // ₹38,16,000
    expect(f.costOfSales).toBe(31720000);
    expect(f.heads['6100']).toBe(48000000);
    expect(f.heads['6700']).toBe(1205000); // card fees count as a cost
    expect(f.profit).toBe(381600000 - 31720000 - 48000000 - 1205000);
    expect(f.purchaseToSalesBp).toBe(831); // 8.3%: ₹3,17,200 of ₹38,16,000 net sales, after the discounts
  });
  it('takes purchases to sales on net sales, so a discount given raises it', () => {
    const buy = L('2026-10-26', 'purchase', '5000', 10000000, 0);
    const plain = [buy, L('2026-10-26', 'sales', '4000', 0, 100000000)];
    const discounted = [...plain, L('2026-10-26', 'sales', '4900', 20000000, 0)];
    expect(figures(plain, []).purchaseToSalesBp).toBe(1000); // ₹1,00,000 of ₹10,00,000: 10%
    expect(figures(discounted, []).purchaseToSalesBp).toBe(1250); // ₹1,00,000 of ₹8,00,000 net sales: 12.5%
    expect(figures(discounted, []).netSales).toBe(80000000);
  });
  it('leaves taxes and service charge out of sales', () => {
    expect(
      figures(
        [
          L('2026-10-26', 'sales', '4000', 0, 1000000),
          L('2026-10-26', 'sales', '2300', 0, 75000),
          L('2026-10-26', 'sales', '1000', 1075000, 0),
        ],
        [],
      ).netSales,
    ).toBe(1000000);
    const split = [
      L('2026-10-26', 'sales', '4000', 0, 1000000),
      L('2026-10-26', 'sales', '2310', 0, 26250),
      L('2026-10-26', 'sales', '2320', 0, 26250),
      L('2026-10-26', 'sales', '4100', 0, 50000),
      L('2026-10-26', 'sales', '1015', 1102500, 0),
    ];
    expect(figures(split, [])).toMatchObject({ netSales: 1000000, serviceCharge: 50000 });
  });
  it('counts the service charge in profit, on its own line', () => {
    const f = figures(
      [
        L('2026-10-26', 'sales', '4000', 0, 1000000),
        L('2026-10-26', 'sales', '4100', 0, 50000),
        L('2026-10-26', 'sales', '1000', 1050000, 0),
        L('2026-10-26', 'purchase', '5000', 300000, 0),
        L('2026-10-26', 'purchase', '1000', 0, 300000),
      ],
      [],
    );
    expect(f).toMatchObject({ netSales: 1000000, serviceCharge: 50000, costOfSales: 300000, profit: 750000 });
  });
  it('gives covers and spend per cover from the reports’ net sales (before taxes and service), and nothing without covers', () => {
    const pos: PosDay[] = [
      {
        business_date: '2026-10-26',
        gross_kobo: 391200000,
        discounts_kobo: 9600000,
        covers: 212,
        taxes_kobo: 0,
        service_charge_kobo: 0,
      },
      {
        business_date: '2026-10-27',
        gross_kobo: 100000000,
        discounts_kobo: 0,
        covers: null,
        taxes_kobo: 0,
        service_charge_kobo: 0,
      },
    ];
    expect(figures([], pos)).toMatchObject({ covers: 212, avgSpend: 1800000 });
    expect(figures([], [pos[1]!])).toMatchObject({ covers: null, avgSpend: null });
    // ₹2,12,000 of taxes and service in the same gross: ₹17,000 a cover, not ₹18,000.
    expect(figures([], [{ ...pos[0]!, taxes_kobo: 15900000, service_charge_kobo: 5300000 }])).toMatchObject({
      avgSpend: 1700000,
    });
  });
  it('puts each day in its period', () => {
    const g = growth(ALL, [], periods('2026-10-26', '2026-11-08', 'week'), 'week');
    expect(g.map((x) => x.netSales)).toEqual([381600000, 0]);
    expect(g.map((x) => x.heads['6700'])).toEqual([1205000, 0]);
  });
});

describe('cash flow', () => {
  const ps = periods('2026-10-26', '2026-11-08', 'week');
  const f = cashFlow(ALL, { cash: 5000000, bank: 650000000 }, ps, 'week');
  it('sorts money in and out by what caused it, and banking moves nothing', () => {
    expect(f[0]!.in).toEqual({ sales: 64000000 + 71600000, cards: 239795000, otherIn: 0 });
    expect(f[0]!.out).toEqual({ suppliers: 4230000, costs: 48000000, otherOut: 0 });
    expect(f[1]!.out.suppliers).toBe(59600000);
    expect(f[0]!.net).toBe(f[0]!.totalIn - f[0]!.totalOut);
  });
  it('carries the balance from the start of the range, cash and bank apart', () => {
    expect(f[0]!.cash).toBe(5000000 + 64000000 - 4230000 - 50000000);
    expect(f[0]!.bank).toBe(650000000 + 71600000 - 48000000 + 239795000 + 50000000);
    expect(f[1]!.bank).toBe(f[0]!.bank - 59600000);
    expect(f[0]!.cash + f[0]!.bank - 655000000).toBe(f[0]!.net);
  });
  it("doesn't count an opening balance as money in", () => {
    const o = cashFlow(
      [L('2026-10-25', 'opening', '1020', 650000000, 0), L('2026-10-25', 'opening', '3900', 0, 650000000)],
      { cash: 0, bank: 0 },
      periods('2026-10-25', '2026-10-25', 'day'),
      'day',
    );
    expect(o[0]).toMatchObject({ totalIn: 0, bank: 650000000 });
  });
});

describe('comparing and where the money goes', () => {
  it('gives the change against the period before, and nothing to compare with zero', () => {
    expect(compare(110, 100).changeBp).toBe(1000);
    expect(compare(-50, -100).changeBp).toBe(5000);
    expect(compare(10, 0).changeBp).toBeNull();
    expect(compare(null, 5).changeBp).toBeNull();
  });
  it("keeps purchases and the biggest heads, folds the rest into Other, with each one's share of sales", () => {
    const g = growth(ALL, [], periods('2026-10-26', '2026-11-08', 'week'), 'week');
    const s = spendSeries(g, 1);
    expect(s.series.map((x) => x.label)).toEqual(['Purchases', 'Utilities, gas and fuel', 'Other costs']);
    expect(s.series[0]!.shareBp).toBe(831);
    expect(s.rows[0]).toMatchObject({ purchases: 31720000, h6100: 48000000, other: 1205000 });
  });
});
