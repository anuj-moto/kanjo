import { describe, expect, it } from 'vitest';
import { type BillContext, checkBill, expectedOn, inr, orderMessage, priceOrder, whatsappLink } from '../src';

describe('orders', () => {
  const last = new Map([
    ['tomatoes crate', inr(900)],
    ['onions bag', inr(1_600)],
  ]);
  it('prices each line from the last approved price; a new item has no price yet', () => {
    const p = priceOrder(
      [
        { item: 'Tomatoes (crate)', qty: 4 },
        { item: 'Onions (Bag)', qty: 2 },
      ],
      last,
    );
    expect(p.total).toBe(inr(6_800));
    expect(p.complete).toBe(true);
    const q = priceOrder(
      [
        { item: 'Tomatoes (crate)', qty: 4 },
        { item: 'Green chillies (kg)', qty: 2 },
      ],
      last,
    );
    expect(q.lines[1]).toMatchObject({ unitPrice: null, amount: null });
    expect(q).toMatchObject({ total: inr(3_600), complete: false });
  });
  it('a standing order is expected every day from its start until stopped', () => {
    const o = { forDate: '2026-10-26', standing: true, standingUntil: null };
    expect(expectedOn(o, '2026-10-25')).toBe(false);
    expect(expectedOn(o, '2026-10-30')).toBe(true);
    expect(expectedOn({ ...o, standingUntil: '2026-10-28' }, '2026-10-29')).toBe(false);
    expect(expectedOn({ ...o, standing: false }, '2026-10-27')).toBe(false);
  });
  it('writes the WhatsApp message with quantities only, naming the outlet when it is given', () => {
    const items = [{ item: 'Tomatoes (crate)', qty: 4 }];
    expect(orderMessage('Fresh Farm Vegetables', '2026-10-29', items, false, 'Saffron & Salt Bandra')).toBe(
      'Hello Fresh Farm Vegetables, Saffron & Salt Bandra order for Thu, 29 Oct:\n- Tomatoes (crate): 4\nPlease confirm. Thank you.',
    );
    expect(orderMessage('Fresh Farm Vegetables', '2026-10-29', items)).toBe(
      'Hello Fresh Farm Vegetables, order for Thu, 29 Oct:\n- Tomatoes (crate): 4\nPlease confirm. Thank you.',
    );
    expect(orderMessage('Fresh Farm Vegetables', '2026-10-26', items, true, 'Saffron & Salt Bandra')).toBe(
      'Hello Fresh Farm Vegetables, Saffron & Salt Bandra order for every day from Mon, 26 Oct:\n- Tomatoes (crate): 4\nPlease confirm. Thank you.',
    );
    expect(whatsappLink('a b')).toBe('https://wa.me/?text=a%20b');
    expect(whatsappLink('a', '+91 98200-12301')).toBe('https://wa.me/919820012301?text=a'); // straight to the supplier's chat
  });
  it('a bill against an order is checked against the order, and an unpriced order skips the total check', () => {
    const lines = [{ item: 'Tomatoes (crate)', qty: 4, unitPrice: inr(900), amount: inr(3_600) }];
    const bill = {
      supplierId: 'veg',
      invoiceNo: 'INV-1',
      billDate: '2026-10-28',
      mode: 'credit' as const,
      hasBillPhoto: true,
      hasGoodsPhoto: true,
      typedTotal: inr(3_600),
      reads: [
        { status: 'read' as const, total: inr(3_600), lines },
        { status: 'read' as const, total: inr(3_600), lines },
      ] as const,
    };
    const ctx = (expectedTotal: number | null): BillContext => ({
      order: { kind: 'approved', expectedTotal: expectedTotal as never },
      lastApprovedPrice: {},
      postedInvoiceKeys: new Set(),
      sameAmountWithinWindow: false,
      today: '2026-10-28',
    });
    expect(checkBill({ ...bill, reads: [...bill.reads] }, ctx(inr(3_600))).verdict).toBe('post');
    expect(checkBill({ ...bill, reads: [...bill.reads] }, ctx(inr(3_000))).flags).toContain('order');
    expect(checkBill({ ...bill, reads: [...bill.reads] }, ctx(null)).verdict).toBe('post');
  });
});
