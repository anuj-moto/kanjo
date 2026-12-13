import { describe, expect, it } from 'vitest';
import {
  type BillContext,
  type BillInput,
  DEFAULT_POLICY,
  checkBill,
  checkCashCount,
  checkPayment,
  checkSalesDay,
  inr,
  invoiceKey,
  kobo,
} from '../src';

// The walkthrough's vegetable bill (INV-4471, ₹7,520) and fish bill (KCS-2291, ₹28,000).
const vegLines = [
  { item: 'Tomatoes (crate)', qty: 4, unitPrice: inr(900), amount: inr(3_600) },
  { item: 'Onions (bag)', qty: 2, unitPrice: inr(1_600), amount: inr(3_200) },
  { item: 'Capsicum (kg)', qty: 6, unitPrice: inr(120), amount: inr(720) },
];
const read = (total: number, lines = vegLines) => ({ status: 'read' as const, total: inr(total), lines });
const bill = (over: Partial<BillInput> = {}): BillInput => ({
  supplierId: 'veg',
  invoiceNo: 'INV-4471',
  billDate: '2026-10-26',
  mode: 'credit',
  hasBillPhoto: true,
  hasGoodsPhoto: true,
  typedTotal: inr(7_520),
  reads: [read(7_520), read(7_520)],
  ...over,
});
const ctx = (over: Partial<BillContext> = {}): BillContext => ({
  order: { kind: 'approved', expectedTotal: inr(7_520) },
  lastApprovedPrice: { 'Tomatoes (crate)': inr(900), 'Onions (bag)': inr(1_600), 'Capsicum (kg)': inr(120) },
  postedInvoiceKeys: new Set(),
  sameAmountWithinWindow: false,
  today: '2026-10-26',
  ...over,
});

describe('C-A-P checks on a purchase bill', () => {
  it('a clean bill matching its order posts', () => {
    const o = checkBill(bill(), ctx());
    expect(o.verdict).toBe('post');
    expect(o.checks.every((c) => c.ok)).toBe(true);
  });
  it('a 22% price rise goes to the owner, with the reason in words', () => {
    const fish = [
      { item: 'Pomfret (kg)', qty: 25, unitPrice: inr(900), amount: inr(22_500) },
      { item: 'Prawns (kg)', qty: 10, unitPrice: inr(550), amount: inr(5_500) },
    ];
    const o = checkBill(
      bill({
        supplierId: 'fish',
        invoiceNo: 'KCS-2291',
        typedTotal: inr(28_000),
        reads: [read(28_000, fish), read(28_000, fish)],
      }),
      ctx({
        order: { kind: 'approved', expectedTotal: inr(27_000) },
        lastApprovedPrice: { 'Pomfret (kg)': inr(900), 'Prawns (kg)': inr(450) },
      }),
    );
    expect(o.verdict).toBe('owner');
    expect(o.flags).toContain('price_owner');
    expect(o.reasons.join(' ')).toMatch(/Prawns \(kg\) at ₹550 is 22\.2% above the last approved ₹450/);
  });
  it('the same invoice sent twice is blocked', () => {
    expect(checkBill(bill(), ctx({ postedInvoiceKeys: new Set([invoiceKey('veg', 'inv-4471')]) })).verdict).toBe(
      'blocked',
    );
  });
  it('a blurry total becomes a question, never a guess', () => {
    const o = checkBill(bill({ reads: [{ status: 'unclear', total: null, lines: [] }, read(7_520)] }), ctx());
    expect(o.verdict).toBe('question');
  });
  it('when the receiver and the reading disagree, nothing posts until the paper is re-checked', () => {
    const o = checkBill(
      bill({ typedTotal: inr(1_750), reads: [read(1_150, []), read(1_150, [])] }),
      ctx({ order: { kind: 'none' } }),
    );
    expect(o.verdict).toBe('question');
    expect(o.reasons[0]).toMatch(/Typed total ₹1,750 differs from the reading ₹1,150/);
  });
  it('lines that do not add up to the total are an exception', () => {
    const o = checkBill(bill({ typedTotal: inr(7_720), reads: [read(7_720), read(7_720)] }), ctx());
    expect(o.verdict).toBe('exception');
    expect(o.reasons.join(' ')).toMatch(/Lines add to ₹7,520, the total says ₹7,720/);
  });
  it('a round-off up to the limit in force passes as rounding; a paisa more is an exception', () => {
    const at = (paise: number, policy = DEFAULT_POLICY) => {
      const r = { status: 'read' as const, total: kobo(inr(7_520) + paise), lines: vegLines };
      return checkBill(
        bill({ typedTotal: r.total, reads: [r, r] }),
        ctx({ order: { kind: 'approved', expectedTotal: r.total } }),
        policy,
      );
    };
    expect(at(100).verdict).toBe('post');
    expect(at(100).checks.find((c) => c.code === 'A')).toMatchObject({
      ok: true,
      detail: 'Total rounded up by ₹1, within the ₹1 allowed',
    });
    expect(at(-100).verdict).toBe('post');
    expect(at(101).verdict).toBe('exception');
    expect(at(-101).reasons.join(' ')).toMatch(/Lines add to ₹7,520, the total says ₹7,518\.99/);
    expect(at(100, { ...DEFAULT_POLICY, lineRounding: kobo(50) }).verdict).toBe('exception'); // the limit comes from the policy
  });
  it('an unordered buy above the ₹25,000 limit needs the owner; below it posts', () => {
    const noLines = (t: number) =>
      bill({
        supplierId: 'shop',
        invoiceNo: null,
        noInvoiceNoPrinted: true,
        mode: 'cash',
        typedTotal: inr(t),
        reads: [read(t, []), read(t, [])],
      });
    expect(checkBill(noLines(2_350), ctx({ order: { kind: 'none' } })).verdict).toBe('post');
    expect(checkBill(noLines(25_000), ctx({ order: { kind: 'none' } })).verdict).toBe('post');
    const over = checkBill(noLines(27_500), ctx({ order: { kind: 'none' } }));
    expect(over.verdict).toBe('owner');
    expect(over.reasons).toContain('No order, and ₹27,500 is above the ₹25,000 limit');
  });
  it('missing photos, dates or totals are asked for', () => {
    const o = checkBill(bill({ hasGoodsPhoto: false, typedTotal: null }), ctx());
    expect(o.verdict).toBe('question');
    expect(o.reasons[0]).toBe('Missing: goods photo, typed total');
  });
  it('old or future-dated bills are exceptions', () => {
    expect(checkBill(bill({ billDate: '2026-10-10' }), ctx()).verdict).toBe('exception');
    expect(checkBill(bill({ billDate: '2026-10-28' }), ctx()).verdict).toBe('exception');
  });

  it('a total just over the order limit never reads as within it', () => {
    // ₹7,520 ordered, ₹7,899 billed: 5.04% away, over the 5% limit. One decimal would print "5.0%".
    const lines = [{ item: 'Tomatoes (crate)', qty: 1, unitPrice: inr(7_899), amount: inr(7_899) }];
    const o = checkBill(
      bill({ typedTotal: inr(7_899), reads: [read(7_899, lines), read(7_899, lines)] }),
      ctx({ lastApprovedPrice: {} }),
    );
    expect(o.verdict).toBe('exception');
    expect(o.reasons.join(' ')).toMatch(/5\.04% away from the order \(limit 5%\)/);
  });
  it('a cash bill bigger than the till goes to the owner and says why', () => {
    const o = checkBill(bill({ mode: 'cash' }), ctx({ cashInTill: inr(5_000) }));
    expect(o.verdict).toBe('owner');
    expect(o.flags).toContain('cash');
    expect(o.reasons.join(' ')).toMatch(
      /Paid ₹7,520 in cash, but the cash counter should hold only ₹5,000 before today's cash sales/,
    );
  });
  it('a cash bill the till can cover, or a credit bill of any size, is not stopped for cash', () => {
    expect(checkBill(bill({ mode: 'cash' }), ctx({ cashInTill: inr(7_520) })).verdict).toBe('post');
    expect(checkBill(bill({ mode: 'credit' }), ctx({ cashInTill: inr(1_000) })).verdict).toBe('post');
    expect(checkBill(bill({ mode: 'cash' }), ctx()).verdict).toBe('post');
  });
});

describe('sales, cash and payment checks', () => {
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
  it('a card slip that does not match the POS stops the day', () => {
    expect(checkSalesDay(pos, inr(52_000)).verdict).toBe('exception');
    const ok = checkSalesDay(pos, inr(52_200));
    expect(ok.verdict).toBe('post');
    expect(ok.net).toBe(inr(1_61_700));
    expect(ok.averagePerCover).toBe(inr(1_162));
  });
  it('a void without a reason stops the day', () => {
    expect(checkSalesDay({ ...pos, voids: [{ amount: inr(450) }] }, inr(52_200)).verdict).toBe('exception');
  });
  it('a ₹200 shortage posts (within ₹500); up to ₹2,000 the GM explains; more goes to the owner', () => {
    const c = {
      openingFloat: inr(50_000),
      cashSales: inr(26_500),
      cashPurchases: inr(2_350),
      cashCosts: inr(0),
      banked: inr(0),
    };
    const ok = checkCashCount({ ...c, counted: inr(73_950) });
    expect([ok.expected, ok.difference, ok.verdict]).toEqual([inr(74_150), inr(-200), 'post']);
    expect(checkCashCount({ ...c, counted: inr(73_150) }).verdict).toBe('exception');
    expect(checkCashCount({ ...c, counted: inr(71_650) }).verdict).toBe('owner');
  });
  it('a payment above what is owed is refused, and says the owner would have to authorise an advance', () => {
    expect(checkPayment(inr(75_000), inr(70_500))).toEqual({
      ok: false,
      detail: '₹70,500 is owed; paying ₹75,000 needs the owner to authorise an advance',
    });
    expect(checkPayment(inr(70_500), inr(70_500)).ok).toBe(true);
  });
});
