import { beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../support/setup';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { noticesOf, today, told, waitingFor } from '../support/views';
import { decideOrder, didntCome, placeOrders, sentToSupplier, splitOrder } from '@/app/(app)/orders/actions';
import { currentLines, expectedDeliveries, orderDetail } from '@/server/orders';

// Ordering: the head chef asks, the GM decides or passes it up, the owner decides what reaches them, and the receiver
// expects what was sent.

let w: World;
beforeAll(() => {
  w = world('Ordering');
});

const order = (supplierId: string, item: string, qty: string, note = '') =>
  placeOrders({ forDate: today(), requestId: null, note, groups: [{ supplierId, items: [{ item, qty }] }] });
const placed = async (p: ReturnType<typeof order>) => {
  const r = await p;
  if (r.kind !== 'sent') throw new Error(`order not placed: ${r.message}`);
  return r.orders[0]!;
};

describe('Ordering', () => {
  it("the head chef's order waits for the GM, who is told; it doesn't wait for the owner", async () => {
    await as(w.people.chef);
    const o = await placed(order(w.suppliers.veg, 'Tomatoes (crate)', '10'));
    expect(o.status).toBe('submitted');
    expect((await waitingFor(w, 'gm')).orders.map((x) => x.id)).toContain(o.id);
    expect((await waitingFor(w, 'owner')).orders.map((x) => x.id)).not.toContain(o.id);
    expect(await told(w, 'gm', /order/i)).toBe(true);
    expect(await noticesOf(w, 'chef')).toHaveLength(0); // nobody is told about their own action
  });

  it('the GM trims an order and approves it; the chef is told and the trimmed quantity is what stands', async () => {
    await as(w.people.chef);
    const o = await placed(order(w.suppliers.veg, 'Onions (bag)', '20'));
    await as(w.people.gm);
    const r = await decideOrder(o.id, {
      action: 'approve',
      items: [{ item: 'Onions (bag)', qty: '15' }],
      standing: null,
      note: 'Fifteen is enough',
    });
    expect(r).toEqual({ ok: true, status: 'approved' });
    const d = await orderDetail(w.people.gm.id, o.id);
    const lines = currentLines(d!.o);
    expect(lines.map((l) => [l.item, l.qty_milli])).toEqual([['Onions (bag)', 15_000]]);
    expect(await told(w, 'chef', /approved/i)).toBe(true);
  });

  it('the GM passes an order up to the owner, who approves it; it then waits for the owner only', async () => {
    await as(w.people.chef);
    const o = await placed(order(w.suppliers.fish, 'Pomfret (kg)', '6'));
    await as(w.people.gm);
    expect(
      await decideOrder(o.id, { action: 'escalate', items: null, standing: null, note: 'Bigger than usual' }),
    ).toEqual({ ok: true, status: 'escalated' });
    expect((await waitingFor(w, 'owner')).orders.map((x) => x.id)).toContain(o.id);
    expect((await waitingFor(w, 'gm')).orders.map((x) => x.id)).not.toContain(o.id);
    expect(await told(w, 'owner', /order/i)).toBe(true);
    // Once escalated, only the owner decides.
    expect((await decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' })).ok).toBe(false);
    await as(w.people.owner);
    expect(await decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' })).toEqual({
      ok: true,
      status: 'approved',
    });
  });

  it("the GM's own order goes straight to the owner, and the GM can't approve it themselves", async () => {
    await as(w.people.gm);
    const o = await placed(order(w.suppliers.drinks, 'Soda (crate)', '4'));
    expect(o.status).toBe('escalated');
    expect((await decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' })).ok).toBe(false);
    expect((await waitingFor(w, 'owner')).orders.map((x) => x.id)).toContain(o.id);
  });

  it("the owner's own order is approved at once", async () => {
    await as(w.people.owner);
    expect((await placed(order(w.suppliers.drinks, 'Mineral water (case)', '12'))).status).toBe('approved');
  });

  it('turning an order down needs a reason, and the chef is told', async () => {
    await as(w.people.chef);
    const o = await placed(order(w.suppliers.veg, 'Kashmiri saffron (g)', '50'));
    await as(w.people.gm);
    expect((await decideOrder(o.id, { action: 'reject', items: null, standing: null, note: '' })).ok).toBe(false);
    expect(
      await decideOrder(o.id, { action: 'reject', items: null, standing: null, note: 'Not on the menu this week' }),
    ).toEqual({ ok: true, status: 'rejected' });
    expect(await told(w, 'chef', /not approved|rejected|turned down/i)).toBe(true);
  });

  it('once the GM marks an order sent, the receiver expects it today and is told', async () => {
    await as(w.people.chef);
    const o = await placed(order(w.suppliers.veg, 'Capsicum (kg)', '5'));
    await as(w.people.gm);
    await decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' });
    expect(await sentToSupplier(o.id, null, 'Called Ramesh')).toMatchObject({ ok: true });
    const expected = await expectedDeliveries(w.people.receiver.id, w.outlet);
    expect(expected.find((e) => e.order_id === o.id)).toMatchObject({
      status: 'expected',
      supplierName: w.supplierNames.veg,
    });
    expect(await told(w, 'receiver', /confirmed|sent/i)).toBe(true);
  });

  it("a delivery that didn't come is recorded once, and the GM is told and sees it missed", async () => {
    await as(w.people.owner);
    const o = await placed(order(w.suppliers.fish, 'Prawns (kg)', '3'));
    await as(w.people.receiver);
    expect(await didntCome(o.id, 'Supplier says tomorrow')).toMatchObject({ ok: true });
    expect((await didntCome(o.id, 'Again')).ok).toBe(false);
    expect((await waitingFor(w, 'gm')).missed.map((d) => d.order_id)).toContain(o.id);
    expect(await told(w, 'gm', /didn.t come|didn’t come|missed/i)).toBe(true);
  });

  it('every staff member can order, the receiver too; the accountant cannot', async () => {
    await as(w.people.receiver);
    expect((await order(w.suppliers.veg, 'Coriander (bunch)', '20')).kind).toBe('sent');
    await as(w.people.accountant);
    expect(await order(w.suppliers.veg, 'Coriander (bunch)', '20')).toEqual({
      kind: 'invalid',
      message: 'Ordering is not one of your duties here.',
    });
  });

  it('the owner viewing the app as the chef cannot order for them', async () => {
    await as(w.people.owner, { viewAs: w.people.chef });
    expect(await order(w.suppliers.veg, 'Coriander (bunch)', '20')).toMatchObject({
      kind: 'invalid',
      message: expect.stringMatching(/viewing as someone else/),
    });
  });

  it("an order can't be for a day already past", async () => {
    await as(w.people.chef);
    const r = await placeOrders({
      forDate: '2020-01-01',
      requestId: null,
      note: '',
      groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Bhindi (kg)', qty: '2' }] }],
    });
    expect(r.kind).toBe('invalid');
  });

  it("Claude sorts the chef's message into items for each supplier, matched by name", async () => {
    claude.script('order', {
      groups: [
        {
          supplier_name: w.supplierNames.veg,
          items: [
            { item: 'Tomatoes (crate)', qty: '10', status: 'read' },
            { item: 'Onions (bag)', qty: '5', status: 'read' },
          ],
        },
      ],
    });
    await as(w.people.chef);
    const r = await splitOrder(`10 crates of tomatoes and 5 bags of onions from ${w.supplierNames.veg}`);
    expect(r.kind).toBe('split');
    if (r.kind !== 'split') return;
    expect(r.groups[0]).toMatchObject({
      supplierId: w.suppliers.veg,
      items: [
        { item: 'Tomatoes (crate)', qty: '10' },
        { item: 'Onions (bag)', qty: '5' },
      ],
    });
  });

  it('with Claude down, the chef is told to add items by hand, and the message is kept', async () => {
    claude.fail('order', 529, 3);
    await as(w.people.chef);
    const r = await splitOrder('some surmai please');
    expect(r).toMatchObject({ kind: 'failed', message: expect.stringMatching(/by hand/) });
  });

  it('without a Claude key, sorting is off and ordering by hand still works', async () => {
    const key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await as(w.people.chef);
      expect(await splitOrder('10 crates of tomatoes')).toEqual({ kind: 'off' });
      expect((await placed(order(w.suppliers.veg, 'Tomatoes (crate)', '10'))).status).toBe('submitted');
    } finally {
      process.env.ANTHROPIC_API_KEY = key;
    }
  });
});
