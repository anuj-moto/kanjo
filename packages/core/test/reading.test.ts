import { describe, expect, it } from 'vitest';
import {
  type BillContext,
  type BillInput,
  checkBill,
  exceptionRoute,
  inr,
  itemKey,
  matchSupplier,
  parseBillDate,
  readingEdits,
  toQtyMilli,
} from '../src';

describe('turning a reading into what the checks need', () => {
  it('two spellings of one name share a key, the same rule the database uses', () => {
    expect(itemKey('Tomatoes (Crate)')).toBe('tomatoes crate');
    expect(itemKey('  FRESH FARM-VEGETABLES Pvt. Ltd. ')).toBe('fresh farm vegetables pvt ltd');
  });
  it('keeps quantities as whole thousandths', () => {
    expect(toQtyMilli(4.5)).toBe(4500);
    expect(toQtyMilli(0.125)).toBe(125);
  });
  it('reads printed dates day first, as Indian bills print them, and an either-way date only inside the last week', () => {
    expect(parseBillDate('26/10/2026', '2026-10-28')).toBe('2026-10-26');
    expect(parseBillDate('26-10-26', '2026-10-28')).toBe('2026-10-26');
    expect(parseBillDate('26 Oct 2026', '2026-10-28')).toBe('2026-10-26');
    expect(parseBillDate('2026-10-26', '2026-10-28')).toBe('2026-10-26');
    expect(parseBillDate('03/10/26', '2026-10-28')).toBeNull(); // 3 Oct or 10 Mar: outside the week either way
    expect(parseBillDate('27/10/26', '2026-10-28')).toBe('2026-10-27'); // only one way round it can be
    expect(parseBillDate('31/02/2026', '2026-10-28')).toBeNull();
    expect(parseBillDate('yesterday', '2026-10-28')).toBeNull();
  });
  it('matches a printed supplier name only when it points at one supplier', () => {
    const known = [
      { supplierId: 'veg', name: 'Fresh Farm Vegetables' },
      { supplierId: 'veg', name: 'FFV Pvt Ltd' },
      { supplierId: 'fish', name: 'Konkan Coast Seafood' },
      { supplierId: 'drinks', name: 'City Beverages' },
    ];
    expect(matchSupplier('FRESH FARM VEGETABLES', known)).toBe('veg');
    expect(matchSupplier('Fresh Farm Vegetables Pvt Ltd, APMC Vashi', known)).toBe('veg');
    expect(matchSupplier('Konkan', known)).toBe('fish');
    expect(matchSupplier('Fresh vegetables', known)).toBe('veg'); // a word skipped, as a chef types it
    expect(matchSupplier('Mumbai Market', known)).toBeNull();
    expect(matchSupplier('Fresh seafood', known)).toBeNull(); // words from two names match neither
  });
  it('names the fields changed away from a clear reading', () => {
    const clear = { 'invoice number': 'INV-4471', 'line 1 amount': '3,600' };
    expect(readingEdits(clear, { 'invoice number': 'inv-4471', 'line 1 amount': '3,600' })).toEqual([]);
    expect(readingEdits(clear, { 'invoice number': 'INV-4471', 'line 1 amount': '3,000' })).toEqual(['line 1 amount']);
    expect(readingEdits(clear, { 'invoice number': 'INV-4471' })).toEqual(['line 1 amount']); // a removed line counts
  });
  it('sends a failed bill to the GM unless only the owner can clear it', () => {
    expect(exceptionRoute('exception', false)).toBe('gm');
    expect(exceptionRoute('owner', false)).toBe('owner');
    expect(exceptionRoute('blocked', false)).toBe('owner');
    expect(exceptionRoute('exception', true)).toBe('owner'); // the GM's own bill
  });
});

describe('checks on a bill that was read', () => {
  const lines = [{ item: 'Tomatoes (crate)', qty: 4, unitPrice: inr(900), amount: inr(3_600) }];
  const read = (total: number) => ({ status: 'read' as const, total: inr(total), lines });
  const bill = (over: Partial<BillInput> = {}): BillInput => ({
    supplierId: 'veg',
    invoiceNo: 'INV-1',
    billDate: '2026-10-26',
    mode: 'credit',
    hasBillPhoto: true,
    hasGoodsPhoto: true,
    typedTotal: inr(3_600),
    reads: [read(3_600), read(3_600)],
    ...over,
  });
  const ctx: BillContext = {
    order: { kind: 'none' },
    lastApprovedPrice: { 'Tomatoes (crate)': inr(900) },
    postedInvoiceKeys: new Set(),
    sameAmountWithinWindow: false,
    today: '2026-10-26',
  };

  it('a clean bill posts and carries its rule version', () => {
    const o = checkBill(bill(), ctx);
    expect(o.verdict).toBe('post');
    expect(o.flags).toEqual([]);
    expect(o.ruleVersion).toBe('checks-1.3');
  });
  it('checks the lines the person confirmed, not only the reading', () => {
    const confirmed = [{ item: 'Tomatoes (crate)', qty: 4, unitPrice: inr(900), amount: inr(3_000) }];
    const o = checkBill(bill({ lines: confirmed }), ctx);
    expect(o.verdict).toBe('exception');
    expect(o.flags).toContain('arithmetic');
    expect(o.reasons.join(' ')).toMatch(/Tomatoes \(crate\): 4 × ₹900 is ₹3,600, the line says ₹3,000/);
  });
  it('a field changed away from a clear reading goes to the GM, named', () => {
    const o = checkBill(bill({ edits: ['invoice number'] }), ctx);
    expect(o.verdict).toBe('exception');
    expect(o.flags).toEqual(['edited']);
    expect(o.reasons.join(' ')).toMatch(/Changed after reading: invoice number/);
  });
  it('a typed total that differs from the reading is flagged for a retake, not a guess', () => {
    const o = checkBill(bill({ typedTotal: inr(4_500) }), ctx);
    expect(o.verdict).toBe('question');
    expect(o.flags).toContain('typed_differs');
  });
  it('flags price, unordered buys over the limit, dates and duplicates by name', () => {
    const dear = [{ item: 'Tomatoes (crate)', qty: 30, unitPrice: inr(1_100), amount: inr(33_000) }];
    const o = checkBill(
      bill({
        typedTotal: inr(33_000),
        reads: [
          { status: 'read', total: inr(33_000), lines: dear },
          { status: 'read', total: inr(33_000), lines: dear },
        ],
        billDate: '2026-10-27',
      }),
      ctx,
    );
    expect(o.verdict).toBe('owner');
    expect(o.flags).toEqual(expect.arrayContaining(['no_order', 'price_owner', 'date']));
    expect(checkBill(bill(), { ...ctx, sameAmountWithinWindow: true }).flags).toEqual(['possible_duplicate']);
  });
});
