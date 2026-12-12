/**
 * Replays the day shown in the live walkthrough (the local seed's Bandra restaurant, 26 October), step by step, through
 * the real checks and posting rules. The final books must match the walkthrough to the rupee. Times are India time.
 */
import { describe, expect, it } from 'vitest';
import {
  Ledger,
  basisPoints,
  cashCount,
  checkBill,
  checkCashCount,
  checkPayment,
  checkSalesDay,
  cost,
  inr,
  invoiceKey,
  ist,
  opening,
  payment,
  purchase,
  routeEntry,
  salesDay,
  settlement,
} from '../src';

const OUT = 'saffron-and-salt-bandra';
const SUP = { veg: 'sup-veg', fish: 'sup-fish', drinks: 'sup-drinks', dry: 'sup-dry' };
const lines = (item: string, qty: number, unit: number) => ({
  item,
  qty,
  unitPrice: inr(unit),
  amount: inr(qty * unit),
});
const read = (total: number, ls: ReturnType<typeof lines>[] = []) => ({
  status: 'read' as const,
  total: inr(total),
  lines: ls,
});

describe('the walkthrough day, replayed', () => {
  let now = ist('2026-10-25 22:00');
  const L = new Ledger(() => now);
  const posted = new Set<string>();

  it('opens with balances agreed to supplier statements', () => {
    L.post(
      opening({
        outletId: OUT,
        businessDate: '2026-10-25',
        idempotencyKey: 'opening',
        cash: inr(50_000),
        bank: inr(6_50_000),
        suppliers: [
          { id: SUP.veg, amount: inr(18_600) },
          { id: SUP.fish, amount: inr(42_500) },
          { id: SUP.drinks, amount: inr(26_800) },
          { id: SUP.dry, amount: inr(1_28_450) },
        ],
      }),
    );
    expect(L.payablesControl()).toBe(inr(2_16_350));
  });

  it('09:40 vegetables: all four checks pass against the standing order and it posts', () => {
    now = ist('2026-10-26 09:40');
    const ls = [lines('Tomatoes (crate)', 4, 900), lines('Onions (bag)', 2, 1_600), lines('Capsicum (kg)', 6, 120)];
    const o = checkBill(
      {
        supplierId: SUP.veg,
        invoiceNo: 'INV-4471',
        billDate: '2026-10-26',
        mode: 'credit',
        hasBillPhoto: true,
        hasGoodsPhoto: true,
        typedTotal: inr(7_520),
        reads: [read(7_520, ls), read(7_520, ls)],
      },
      {
        order: { kind: 'standing', expectedTotal: inr(7_520) },
        lastApprovedPrice: { 'Tomatoes (crate)': inr(900) },
        postedInvoiceKeys: posted,
        sameAmountWithinWindow: false,
        today: '2026-10-26',
      },
    );
    expect(o.verdict).toBe('post');
    L.post(
      purchase({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'bill:veg:INV-4471',
        supplierId: SUP.veg,
        supplierName: 'Fresh Farm Vegetables',
        ref: 'INV-4471',
        amount: inr(7_520),
        mode: 'credit',
      }),
    );
    posted.add(invoiceKey(SUP.veg, 'INV-4471'));
  });

  it('10:15 prawns 22% above the last price wait for the owner, then post on the owner’s approval', () => {
    now = ist('2026-10-26 10:15');
    const ls = [lines('Pomfret (kg)', 25, 900), lines('Prawns (kg)', 10, 550)];
    const o = checkBill(
      {
        supplierId: SUP.fish,
        invoiceNo: 'KCS-2291',
        billDate: '2026-10-26',
        mode: 'credit',
        hasBillPhoto: true,
        hasGoodsPhoto: true,
        typedTotal: inr(28_000),
        reads: [read(28_000, ls), read(28_000, ls)],
      },
      {
        order: { kind: 'approved', expectedTotal: inr(27_000) },
        lastApprovedPrice: { 'Pomfret (kg)': inr(900), 'Prawns (kg)': inr(450) },
        postedInvoiceKeys: posted,
        sameAmountWithinWindow: false,
        today: '2026-10-26',
      },
    );
    expect(o.verdict).toBe('owner');
    expect(o.reasons.join(' ')).toMatch(/Prawns \(kg\) at ₹550 is 22\.2% above the last approved ₹450/);
    now = ist('2026-10-26 10:52'); // the owner approves
    L.post(
      purchase({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'bill:fish:KCS-2291',
        supplierId: SUP.fish,
        supplierName: 'Konkan Coast Seafood',
        ref: 'KCS-2291',
        amount: inr(28_000),
        mode: 'credit',
      }),
    );
  });

  it('11:05 the same vegetable bill sent again is blocked, and a resent request is counted once', () => {
    now = ist('2026-10-26 11:05');
    const before = L.entries.length;
    const o = checkBill(
      {
        supplierId: SUP.veg,
        invoiceNo: 'INV-4471',
        billDate: '2026-10-26',
        mode: 'credit',
        hasBillPhoto: true,
        hasGoodsPhoto: true,
        typedTotal: inr(7_520),
        reads: [read(7_520), read(7_520)],
      },
      {
        order: { kind: 'none' },
        lastApprovedPrice: {},
        postedInvoiceKeys: posted,
        sameAmountWithinWindow: true,
        today: '2026-10-26',
      },
    );
    expect(o.verdict).toBe('blocked');
    L.post(
      purchase({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'bill:veg:INV-4471',
        supplierId: SUP.veg,
        supplierName: 'Fresh Farm Vegetables',
        ref: 'INV-4471',
        amount: inr(7_520),
        mode: 'credit',
      }),
    );
    expect(L.entries.length).toBe(before);
  });

  it('a supermarket cash buy, generator diesel, the sales day with its GST and the cash count post', () => {
    now = ist('2026-10-26 12:30');
    L.post(
      purchase({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'bill:market:1230',
        supplierName: 'Bandra supermarket',
        ref: 'receipt',
        amount: inr(2_350),
        mode: 'cash',
      }),
    );
    L.post(
      cost({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'cost:diesel:1026',
        head: '6100',
        what: 'Generator diesel, 60 litres',
        amount: inr(5_520),
        paidBy: 'bank',
      }),
    );

    now = ist('2026-10-27 00:40'); // after midnight, still the 26th: the business day turns at 06:00
    const pos = {
      gross: inr(1_65_000),
      discounts: inr(3_300),
      covers: 142,
      bills: 58,
      card: inr(52_200),
      cash: inr(26_500),
      transfer: inr(78_000),
      guestCredit: inr(5_000),
      voids: [{ amount: inr(450), reason: 'Wrong table' }],
    };
    expect(checkSalesDay(pos, inr(52_000)).verdict).toBe('exception'); // card slip misread
    expect(checkSalesDay(pos, inr(52_200)).verdict).toBe('post'); // card slip photographed again
    L.post(
      salesDay({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'sales:1026',
        gross: pos.gross,
        discounts: pos.discounts,
        taxesAndService: inr(7_700),
        card: pos.card,
        cash: pos.cash,
        transfer: pos.transfer,
        guestCredit: pos.guestCredit,
      }),
    );

    const cc = checkCashCount({
      openingFloat: inr(50_000),
      cashSales: inr(26_500),
      cashPurchases: inr(2_350),
      cashCosts: inr(0),
      banked: inr(0),
      counted: inr(73_950),
    });
    expect([cc.expected, cc.difference, cc.verdict]).toEqual([inr(74_150), inr(-200), 'post']);
    L.post(
      cashCount({
        outletId: OUT,
        businessDate: '2026-10-26',
        idempotencyKey: 'cash:1026',
        expected: cc.expected,
        counted: inr(73_950),
      })!,
    );
  });

  it('a late bill at 10:20 joins the 26th; after 11:00 India time the 26th refuses entries', () => {
    now = ist('2026-10-27 10:20');
    const route = routeEntry('2026-10-26', now);
    expect(route).toEqual({ postTo: '2026-10-26' });
    L.post(
      purchase({
        outletId: OUT,
        businessDate: route.postTo,
        idempotencyKey: 'bill:veg:INV-4478',
        supplierId: SUP.veg,
        supplierName: 'Fresh Farm Vegetables',
        ref: 'INV-4478',
        amount: inr(1_240),
        mode: 'credit',
      }),
    );
    now = ist('2026-10-27 11:30');
    expect(() =>
      L.post(
        purchase({
          outletId: OUT,
          businessDate: '2026-10-26',
          idempotencyKey: 'bill:late',
          supplierName: 'x',
          ref: '',
          amount: inr(1),
          mode: 'cash',
        }),
      ),
    ).toThrow(/locked/);
  });

  it('the card settlement clears card sales less the 1% fee; a payment cannot exceed what is owed', () => {
    now = ist('2026-10-27 15:00');
    L.post(
      settlement({
        outletId: OUT,
        businessDate: '2026-10-27',
        idempotencyKey: 'settle:1026',
        cardSales: inr(52_200),
        received: inr(51_678),
        fees: inr(522),
        reference: 'CS-1026',
      }),
    );
    now = ist('2026-11-02 10:00');
    expect(L.supplierBalance(SUP.fish)).toBe(inr(70_500));
    expect(checkPayment(inr(75_000), L.supplierBalance(SUP.fish)).ok).toBe(false);
    expect(() =>
      L.post(
        payment({
          outletId: OUT,
          businessDate: '2026-11-02',
          idempotencyKey: 'pay:fish:over',
          supplierId: SUP.fish,
          supplierName: 'Konkan Coast Seafood',
          amount: inr(75_000),
          method: 'bank',
          reference: 'NEFT-1',
        }),
      ),
    ).toThrow(/overpay/);
    L.post(
      payment({
        outletId: OUT,
        businessDate: '2026-11-02',
        idempotencyKey: 'pay:fish:1102',
        supplierId: SUP.fish,
        supplierName: 'Konkan Coast Seafood',
        amount: inr(70_500),
        method: 'bank',
        reference: 'NEFT-2',
      }),
    );
  });

  it('ends on the same books as the walkthrough, to the rupee', () => {
    expect(L.entries.length).toBe(10);
    expect(L.totals()).toEqual({ debits: inr(10_32_530), credits: inr(10_32_530) });
    expect(L.payablesControl()).toBe(inr(1_82_610));
    expect(L.supplierLedgersTotal()).toBe(L.payablesControl());
    expect([
      L.supplierBalance(SUP.veg),
      L.supplierBalance(SUP.fish),
      L.supplierBalance(SUP.drinks),
      L.supplierBalance(SUP.dry),
    ]).toEqual([inr(27_360), inr(0), inr(26_800), inr(1_28_450)]);
    expect(L.balance('1000')).toBe(inr(73_950));
    expect(L.balance('1020')).toBe(inr(7_03_658));
    expect(L.balance('1010')).toBe(inr(0));
    expect(L.balance('1100')).toBe(inr(5_000));
    expect(L.balance('2300')).toBe(-inr(7_700)); // GST and VAT payable: a credit balance
    const purchases26 = L.entriesOn('2026-10-26', 'purchase').reduce((t, e) => t + e.lines[0]!.debit, 0);
    expect(purchases26).toBe(inr(39_110));
    expect(basisPoints(purchases26, inr(1_54_000))).toBe(2540); // 25.4% purchase-to-sales, on net sales before GST
  });
});
