import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { psql } from '../support/stack';
import { sqlText, world, type World } from '../support/world';
import { plusDays, told, today, waitingFor } from '../support/views';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { photo } from '../support/photos';
import { placeOrders } from '@/app/(app)/orders/actions';
import { changeDueDate, payAnAdvance, paySupplier, setAdvanceAgainstBill } from '@/app/(app)/payments/actions';
import { dueAlerts } from '@/server/notifications';
import { dues, paymentHistory } from '@/server/payments';
import { entries, supplierBalances } from '@/server/books';

// Paying suppliers: a credit bill falls due by the supplier's terms or a date the GM sets; the owner and the GM are
// reminded the day before, on the day and every day after until it's paid; only the owner pays, and the books follow.
// Amounts are rupees.

let w: World;
readerOffInThisFile();
beforeAll(() => {
  w = world('Payments');
});

const bill = async (supplierId: string, item: string, qty: number, price: number) => {
  const { documentId, result } = await receiveBill({ by: w.people.receiver, supplierId, lines: [[item, qty, price]] });
  if (result.kind !== 'posted') throw new Error(`bill not posted: ${JSON.stringify(result)}`);
  return documentId;
};
/** A bill for something the owner ordered: with an order, a bill above ₹25,000 posts without waiting for anyone. */
const orderedBill = async (supplierId: string, item: string, qty: number, price: number) => {
  await as(w.people.owner);
  const o = await placeOrders({
    forDate: today(),
    requestId: null,
    note: '',
    groups: [{ supplierId, items: [{ item, qty: String(qty) }] }],
  });
  if (o.kind !== 'sent') throw new Error(`order not placed: ${o.message}`);
  const { documentId, result } = await receiveBill({
    by: w.people.receiver,
    supplierId,
    orderId: o.orders[0]!.id,
    lines: [[item, qty, price]],
  });
  if (result.kind !== 'posted') throw new Error(`bill not posted: ${JSON.stringify(result)}`);
  return documentId;
};
const due = async (documentId: number) =>
  (await dues(w.people.owner.id, w.outlet)).find((d) => d.document_id === documentId);
const alertFor = async (role: 'owner' | 'gm', documentId: number) =>
  (await dueAlerts(w.people[role].id, w.outlet)).find((a) => a.documentId === documentId);
const owed = async (supplierId: string) =>
  (await supplierBalances({ personId: w.people.owner.id }, w.outlet)).find((b) => b.supplier_id === supplierId)
    ?.owed_kobo ?? 0;
const pay = (
  supplierId: string,
  allocations: { documentId: number; amount: string }[],
  o: { key?: string; method?: string; reference?: string; proof?: boolean; tillNote?: string } = {},
) => {
  const fd = new FormData();
  fd.set('key', o.key ?? randomUUID());
  fd.set('supplierId', supplierId);
  fd.set('method', o.method ?? 'bank');
  if (o.tillNote) fd.set('tillNote', o.tillNote);
  fd.set('reference', o.reference ?? 'NEFT/HDFC/0042');
  fd.set('allocations', JSON.stringify(allocations));
  if (o.proof) fd.set('proof', photo('transfer.png'));
  return paySupplier(fd);
};

describe('Payments due and paying suppliers', () => {
  it("a credit bill falls due by the supplier's terms: seven days for vegetables", async () => {
    const id = await bill(w.suppliers.veg, 'Tomatoes (crate)', 10, 900);
    expect(await due(id)).toMatchObject({
      due_date: plusDays(today(), 7),
      outstanding: 900_000,
      supplierName: w.supplierNames.veg,
    });
    expect(await alertFor('owner', id)).toBeUndefined(); // a week away: no reminder yet
  });

  it("the day before it's due, the owner and the GM are both reminded; the accountant sees the bill but isn't nagged", async () => {
    const id = await bill(w.suppliers.veg, 'Onions (bag)', 5, 1600);
    await as(w.people.gm);
    expect(await changeDueDate(id, plusDays(today(), 1), 'Ramesh asked for Friday')).toEqual({ ok: true });
    expect(await alertFor('owner', id)).toMatchObject({ when: 'tomorrow', outstanding: 800_000 });
    expect(await alertFor('gm', id)).toMatchObject({ when: 'tomorrow' });
    expect((await waitingFor(w, 'accountant')).due).toHaveLength(0);
    expect((await dues(w.people.accountant.id, w.outlet)).some((d) => d.document_id === id)).toBe(true);
  });

  it('on the due date the reminder says today', async () => {
    const id = await bill(w.suppliers.veg, 'Garlic (kg)', 20, 300);
    await as(w.people.gm);
    await changeDueDate(id, today(), '');
    expect(await alertFor('owner', id)).toMatchObject({ when: 'today' });
  });

  it('a bill past its due date stays overdue until it is paid', async () => {
    const id = await bill(w.suppliers.veg, 'Ginger (kg)', 30, 210);
    // A bill that fell due three days ago: written straight in, since the app rightly refuses a due date before receiving.
    psql(
      `insert into public.bill_due_dates (document_id, due_date, set_by, note) values (${id}, current_date - 3, ${sqlText(w.people.gm.id)}, 'overdue for the test');`,
    );
    expect(await alertFor('owner', id)).toMatchObject({ when: 'overdue' });
    await as(w.people.owner);
    expect(await pay(w.suppliers.veg, [{ documentId: id, amount: '6,300' }])).toEqual({ ok: true });
    expect(await alertFor('owner', id)).toBeUndefined();
  });

  it("a due date can't be before the bill arrived", async () => {
    const id = await bill(w.suppliers.veg, 'Bhindi (kg)', 25, 80);
    await as(w.people.gm);
    expect(await changeDueDate(id, plusDays(today(), -5), '')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/before it was received/),
    });
  });

  it('the owner pays part of a bill with the transfer screenshot: it still shows what is left, the books and the supplier balance follow, and the GM and accountant are told', async () => {
    const id = await bill(w.suppliers.fish, 'Surmai (kg)', 20, 650);
    const before = await owed(w.suppliers.fish);
    await as(w.people.owner);
    expect(await pay(w.suppliers.fish, [{ documentId: id, amount: '5,000' }], { proof: true })).toEqual({ ok: true });
    expect(await due(id)).toMatchObject({ paid_kobo: 500_000, outstanding: 800_000 });
    expect(await owed(w.suppliers.fish)).toBe(before - 500_000);
    const payment = (await paymentHistory(w.people.owner.id, w.outlet)).find((p) =>
      p.allocations.some((a) => a.bill_id === id),
    )!;
    expect(payment).toMatchObject({ method: 'bank', amount_kobo: 500_000 });
    expect(payment.proof).not.toBeNull();
    const posted = (await entries({ personId: w.people.accountant.id }, w.outlet)).find(
      (e) => e.id === payment.entry_id,
    )!;
    expect(posted.entry_type).toBe('payment');
    expect(posted.journal_lines.find((l) => l.account_code === '1020')?.credit_kobo).toBe(500_000);
    expect(await told(w, 'gm', /paid|payment/i)).toBe(true);
    expect(await told(w, 'accountant', /paid|payment/i)).toBe(true);

    // Then the rest: the bill is settled and drops out of what's due.
    expect(await pay(w.suppliers.fish, [{ documentId: id, amount: '8,000' }])).toEqual({ ok: true });
    expect(await due(id)).toMatchObject({ outstanding: 0 });
  });

  it('paying more than a bill owes, or the same payment twice, is refused', async () => {
    const id = await bill(w.suppliers.drinks, 'Soda (crate)', 12, 600);
    await as(w.people.owner);
    expect(await pay(w.suppliers.drinks, [{ documentId: id, amount: '9,000' }])).toMatchObject({ ok: false });
    const key = randomUUID();
    expect(await pay(w.suppliers.drinks, [{ documentId: id, amount: '3,000' }], { key })).toEqual({ ok: true });
    expect(await pay(w.suppliers.drinks, [{ documentId: id, amount: '3,000' }], { key })).toMatchObject({ ok: false });
    expect(await due(id)).toMatchObject({ outstanding: 420_000 });
  });

  it('a payment needs a bank reference or a word on how it was paid', async () => {
    const id = await bill(w.suppliers.drinks, 'Mineral water (case)', 10, 300);
    await as(w.people.owner);
    expect(await pay(w.suppliers.drinks, [{ documentId: id, amount: '3,000' }], { reference: '' })).toMatchObject({
      ok: false,
    });
  });

  it('a cash payment comes out of cash on hand', async () => {
    const id = await bill(w.suppliers.drinks, 'Ice (bag)', 20, 100);
    await as(w.people.owner);
    expect(
      await pay(w.suppliers.drinks, [{ documentId: id, amount: '2,000' }], {
        method: 'cash',
        reference: 'Paid to Farhan at the door',
      }),
    ).toEqual({ ok: true });
    const p = (await paymentHistory(w.people.owner.id, w.outlet)).find((x) =>
      x.allocations.some((a) => a.bill_id === id),
    )!;
    const posted = (await entries({ personId: w.people.owner.id }, w.outlet)).find((e) => e.id === p.entry_id)!;
    expect(posted.journal_lines.find((l) => l.account_code === '1000')?.credit_kobo).toBe(200_000);
  });

  it('a cash payment the till covers keeps no note', async () => {
    const id = await bill(w.suppliers.drinks, 'Lemons (kg)', 10, 100);
    await as(w.people.owner);
    const key = randomUUID();
    expect(
      await pay(w.suppliers.drinks, [{ documentId: id, amount: '1,000' }], {
        key,
        method: 'cash',
        reference: 'Paid to Farhan',
        tillNote: 'not needed',
      }),
    ).toEqual({ ok: true });
    expect(psql(`select coalesce(till_note, '-') from public.documents where doc_key = 'pay:${key}'`)).toBe('-');
  });

  it('cash beyond what the till should hold needs a word on where it came from; the word is kept and the GM is told', async () => {
    // Two drinks bills for orders, ₹1,24,000 between them: more than is left of the ₹1,00,000 the cash counter started with.
    const a = await orderedBill(w.suppliers.drinks, 'Beer (case)', 20, 3000);
    const b = await orderedBill(w.suppliers.drinks, 'Whisky (case)', 4, 16000);
    const both = [
      { documentId: a, amount: '60,000' },
      { documentId: b, amount: '64,000' },
    ];
    await as(w.people.owner);
    const key = randomUUID();
    const first = await pay(w.suppliers.drinks, both, { key, method: 'cash', reference: 'Paid to Farhan at the door' });
    expect(first).toMatchObject({
      ok: false,
      till: true,
      message: expect.stringMatching(/^The cash counter should hold only ₹[\d,]+ before today's cash sales/),
    });
    expect(await due(a)).toMatchObject({ outstanding: 6_000_000 });
    // With a word on where the cash came from, it posts and the word stays with the payment.
    expect(
      await pay(w.suppliers.drinks, both, {
        key,
        method: 'cash',
        reference: 'Paid to Farhan at the door',
        tillNote: "From today's takings",
      }),
    ).toEqual({ ok: true });
    expect(psql(`select till_note from public.documents where doc_key = 'pay:${key}'`)).toBe("From today's takings");
    expect(await told(w, 'gm', /More than the cash counter held: From today's takings/)).toBe(true);
  });

  it("only the owner pays: the GM can't, and neither can the owner while viewing the app as the GM", async () => {
    const id = await bill(w.suppliers.veg, 'Capsicum (kg)', 20, 150);
    await as(w.people.gm);
    expect(await pay(w.suppliers.veg, [{ documentId: id, amount: '3,000' }])).toEqual({
      ok: false,
      message: 'Only the owner pays suppliers.',
    });
    await as(w.people.owner, { viewAs: w.people.gm });
    expect(await pay(w.suppliers.veg, [{ documentId: id, amount: '3,000' }])).toMatchObject({
      ok: false,
      message: expect.stringMatching(/viewing as someone else/),
    });
  });

  it('an advance paid to a supplier is set against their next bill', async () => {
    await as(w.people.owner);
    const fd = new FormData();
    fd.set('key', randomUUID());
    fd.set('supplierId', w.suppliers.fish);
    fd.set('method', 'bank');
    fd.set('reference', 'ADV/001');
    fd.set('amount', '15,000');
    fd.set('confirmed', 'yes');
    expect(await payAnAdvance(fd)).toEqual({ ok: true });
    const advance = (await paymentHistory(w.people.owner.id, w.outlet)).find(
      (p) => p.advance && p.supplier_id === w.suppliers.fish,
    )!;
    const id = await bill(w.suppliers.fish, 'Prawns (kg)', 40, 600);
    await as(w.people.owner);
    expect(await setAdvanceAgainstBill(advance.id, id, '15,000')).toEqual({ ok: true });
    expect(await due(id)).toMatchObject({ outstanding: 900_000 });
    // The advance is used up.
    expect((await setAdvanceAgainstBill(advance.id, id, '1,000')).ok).toBe(false);
  });

  it('a cash advance beyond the till needs the same word', async () => {
    await as(w.people.owner);
    const fd = new FormData();
    fd.set('key', randomUUID());
    fd.set('supplierId', w.suppliers.fish);
    fd.set('method', 'cash');
    fd.set('reference', 'Cash to Sandeep');
    fd.set('amount', '50,000');
    fd.set('confirmed', 'yes');
    // The cash payment before this one emptied the cash counter, and the answer says so plainly.
    expect(await payAnAdvance(fd)).toMatchObject({
      ok: false,
      till: true,
      message: expect.stringMatching(/^The cash counter should be empty before today's cash sales/),
    });
    fd.set('tillNote', 'Two days of takings kept back');
    expect(await payAnAdvance(fd)).toEqual({ ok: true });
  });
});
