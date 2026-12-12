import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../support/setup';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { plusDays, told, today, waitingFor } from '../support/views';
import { detailsFor, receiveBill, startBill } from '../support/bills';
import { billReading } from '../support/fake-claude';
import { photo } from '../support/photos';
import { decideOrder, placeOrders } from '@/app/(app)/orders/actions';
import { fixException, resolveException } from '@/app/(app)/exceptions/actions';
import { addPhotoToBill, sendTypedBill } from '@/app/(app)/record/actions';
import { addBillPhoto, submitBill } from '@/app/(app)/receive/actions';
import { expectedDeliveries } from '@/server/orders';
import { openExceptions } from '@/server/exceptions';
import { entries, supplierBalances } from '@/server/books';
import { calendarDate } from '@/server/dates';

// Receiving: a bill that matches posts straight to the books; anything odd stops for the GM, or for the owner when it's
// big; and Claude's reading of the photo pre-fills the bill when the reader is on. Amounts are whole rupees.

let w: World;
let key: string | undefined;
beforeAll(() => {
  w = world('Receiving');
  key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
});
afterAll(() => {
  process.env.ANTHROPIC_API_KEY = key;
});

const owed = async (supplierId: string) =>
  (await supplierBalances({ personId: w.people.owner.id }, w.outlet)).find((b) => b.supplier_id === supplierId)
    ?.owed_kobo ?? 0;
const exceptionFor = async (documentId: number) =>
  (await openExceptions(w.people.owner.id, w.outlet)).find((x) => x.documents?.id === documentId);

describe('Receiving bills (reader off: people type the bill)', () => {
  it('a bill for an order that came is posted: the delivery is received, the supplier is owed it, and it is in the books', async () => {
    await as(w.people.chef);
    const placed = await placeOrders({
      forDate: today(),
      requestId: null,
      note: '',
      groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Tomatoes (crate)', qty: '10' }] }],
    });
    if (placed.kind !== 'sent') throw new Error(placed.message);
    const orderId = placed.orders[0]!.id;
    await as(w.people.gm);
    await decideOrder(orderId, { action: 'approve', items: null, standing: null, note: '' });

    const before = await owed(w.suppliers.veg);
    const { documentId, result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      orderId,
      lines: [['Tomatoes (crate)', 10, 900]],
    });
    expect(result).toMatchObject({ kind: 'posted', total: 900_000, mode: 'credit' }); // ₹9,000 in paise
    expect(
      (await expectedDeliveries(w.people.receiver.id, w.outlet)).find((d) => d.order_id === orderId),
    ).toMatchObject({ status: 'received', document_id: documentId });
    expect(await owed(w.suppliers.veg)).toBe(before + 900_000);
    const posted = (await entries({ personId: w.people.accountant.id }, w.outlet)).filter(
      (e) => e.entry_type === 'purchase',
    );
    expect(
      posted.some((e) => e.journal_lines.some((l) => l.supplier_id === w.suppliers.veg && l.credit_kobo === 900_000)),
    ).toBe(true);
  });

  it("the next order for the same item is priced from that bill's price", async () => {
    await as(w.people.chef);
    const r = await placeOrders({
      forDate: today(),
      requestId: null,
      note: '',
      groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Tomatoes (crate)', qty: '5' }] }],
    });
    expect(r).toMatchObject({ kind: 'sent', orders: [{ total: 450_000, complete: true }] });
  });

  it('a price more than 10% up stops the bill for the GM, who must give a reason to accept it; then it posts and the receiver is told', async () => {
    // ₹1,000 a crate against the last ₹900 is 11.1% up.
    const { documentId, result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      lines: [['Tomatoes (crate)', 10, 1000]],
    });
    expect(result).toMatchObject({ kind: 'exception', assignedRole: 'gm' });
    const x = (await exceptionFor(documentId))!;
    expect((await waitingFor(w, 'gm')).bills.map((b) => b.id)).toContain(x.id);
    expect((await waitingFor(w, 'owner')).bills.map((b) => b.id)).not.toContain(x.id);
    await as(w.people.gm);
    expect((await resolveException(x.id, 'accept', '')).kind).not.toBe('done');
    expect(await resolveException(x.id, 'accept', 'Tomatoes are scarce this week')).toMatchObject({
      kind: 'done',
      status: 'posted',
    });
    expect(await told(w, 'receiver', /Your bill was posted/)).toBe(true);
  });

  it("a price more than 15% up is the owner's alone: the GM can't clear it, the owner approves it", async () => {
    // The last price is now ₹1,000 (the bill just accepted), so ₹1,180 is 18% up.
    const { documentId, result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      lines: [['Tomatoes (crate)', 10, 1180]],
    });
    expect(result).toMatchObject({ kind: 'exception', assignedRole: 'owner' });
    const x = (await exceptionFor(documentId))!;
    expect((await waitingFor(w, 'owner')).bills.map((b) => b.id)).toContain(x.id);
    await as(w.people.gm);
    expect((await resolveException(x.id, 'accept', 'Looks fine')).kind).not.toBe('done');
    await as(w.people.owner);
    expect(await resolveException(x.id, 'approve', '')).toMatchObject({ kind: 'done', status: 'posted' });
  });

  it('a bill over ₹25,000 with no order goes to the owner', async () => {
    const { result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.drinks,
      lines: [['Beer (case)', 15, 2000]],
    }); // ₹30,000
    expect(result).toMatchObject({ kind: 'exception', assignedRole: 'owner' });
  });

  it('the same invoice number twice is stopped; "it\'s a different bill" sends it to the owner instead', async () => {
    const invoice = `DUP-${randomUUID().slice(0, 6)}`;
    expect(
      (
        await receiveBill({
          by: w.people.receiver,
          supplierId: w.suppliers.fish,
          invoice,
          lines: [['Surmai (kg)', 2, 640]],
        })
      ).result.kind,
    ).toBe('posted');
    const again = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.fish,
      invoice,
      lines: [['Surmai (kg)', 3, 640]],
    });
    expect(again.result).toMatchObject({ kind: 'checked', outcome: { verdict: 'blocked' } });
    const s = {
      by: w.people.receiver,
      supplierId: w.suppliers.fish,
      invoice,
      lines: [['Surmai (kg)', 3, 640]] as [string, number, number][],
    };
    const { documentId } = await startBill(s);
    expect(await submitBill({ ...detailsFor(s, documentId), duplicateOverride: true })).toMatchObject({
      kind: 'exception',
      assignedRole: 'owner',
    });
  });

  it('a cash bill is posted against cash on hand', async () => {
    const { result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      mode: 'cash',
      lines: [['Capsicum (kg)', 20, 150]],
    });
    expect(result).toMatchObject({ kind: 'posted', mode: 'cash' });
    // Cash leaves the cash counter at once: the bill is never owed to the supplier.
    const purchases = (await entries({ personId: w.people.accountant.id }, w.outlet)).filter(
      (e) => e.entry_type === 'purchase',
    );
    expect(
      purchases.some((e) => e.journal_lines.some((l) => l.account_code === '1000' && l.credit_kobo === 300_000)),
    ).toBe(true);
  });

  it('without the goods photo the bill is not saved', async () => {
    const { result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      photos: ['bill_photo'],
      lines: [['Capsicum (kg)', 10, 150]],
    });
    expect(result).toMatchObject({ kind: 'checked', outcome: { verdict: 'question' } });
  });

  it('a bill dated more than a week ago is stopped for the GM', async () => {
    const { result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      billDate: plusDays(calendarDate(), -10),
      lines: [['Garlic (kg)', 10, 200]],
    });
    expect(result).toMatchObject({ kind: 'exception', assignedRole: 'gm' });
  });

  it("the GM corrects a stopped bill's price from the paper; it is checked again and posted", async () => {
    expect(
      (await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.veg, lines: [['Carrots (sack)', 10, 600]] }))
        .result.kind,
    ).toBe('posted');
    // ₹672 a sack against ₹600 is 12% up.
    const { documentId, result } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      lines: [['Carrots (sack)', 13, 672]],
    });
    expect(result).toMatchObject({ kind: 'exception', assignedRole: 'gm' });
    const x = (await exceptionFor(documentId))!;
    await as(w.people.gm);
    expect(
      await fixException(x.id, {
        supplierId: w.suppliers.veg,
        invoiceNo: x.documents!.invoice_no ?? '',
        noInvoiceNo: false,
        billDate: calendarDate(),
        mode: 'credit',
        total: '7,800',
        lines: [{ item: 'Carrots (sack)', qty: '13', unitPrice: '600', amount: '7,800' }],
      }),
    ).toMatchObject({ kind: 'done', status: 'posted' });
  });

  it('the same amount from the same supplier within ten minutes is stopped as a possible double entry', async () => {
    expect(
      (await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.drinks, lines: [['Ice (bag)', 25, 140]] }))
        .result.kind,
    ).toBe('posted');
    const again = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.drinks,
      lines: [['Ice (bag)', 25, 140]],
    });
    expect(again.result).toMatchObject({ kind: 'exception', assignedRole: 'gm' });
  });

  it('a rejected bill never reaches the books, and the receiver is told', async () => {
    const before = await owed(w.suppliers.fish);
    // ₹720 against the last ₹640 is 12.5% up: the GM's to decide.
    const { documentId } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.fish,
      lines: [['Surmai (kg)', 2, 720]],
    });
    const x = (await exceptionFor(documentId))!;
    await as(w.people.gm);
    expect((await resolveException(x.id, 'reject', '')).kind).not.toBe('done');
    expect(await resolveException(x.id, 'reject', 'Fish was not fresh, sent back')).toMatchObject({
      kind: 'done',
      status: 'rejected',
    });
    expect(await owed(w.suppliers.fish)).toBe(before);
    expect(await told(w, 'receiver', /Your bill was rejected/)).toBe(true);
  });

  it('a bill typed in without photos always goes to the GM to look at; the photo can be added afterwards', async () => {
    await as(w.people.receiver);
    const r = await sendTypedBill({
      key: randomUUID(),
      supplierId: w.suppliers.drinks,
      orderId: null,
      invoiceNo: `TY-${randomUUID().slice(0, 6)}`,
      noInvoiceNo: false,
      billDate: calendarDate(),
      mode: 'credit',
      lines: [{ item: 'Mineral water (case)', qty: '4', unitPrice: '300', amount: '1200' }],
      discount: '',
      vat: '',
      total: '1200',
      note: 'Phone camera broken',
    });
    expect(r).toMatchObject({ kind: 'sent', assignedRole: 'gm' });
    if (r.kind !== 'sent') return;
    const fd = new FormData();
    fd.set('photo', photo());
    fd.set('kind', 'bill_photo');
    fd.set('documentId', String(r.documentId));
    expect(await addPhotoToBill(fd)).toEqual({ ok: true });
  });

  it("the accountant can't receive bills: that is for staff, the GM and the owner", async () => {
    await as(w.people.accountant);
    const fd = new FormData();
    fd.set('photo', photo());
    fd.set('kind', 'bill_photo');
    fd.set('docKey', randomUUID());
    expect(await addBillPhoto(fd)).toEqual({ ok: false, message: 'Receiving bills is not one of your duties here.' });
  });
});

describe('Receiving bills with Claude reading the photo', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = key;
  });
  afterAll(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });
  const reading = (total: string, invoice: string) =>
    billReading({
      supplier: w.supplierNames.drinks,
      invoice,
      date: calendarDate(),
      total,
      lines: [{ item: 'Sweet lassi (bottle)', qty: '12', price: '50', amount: '600' }],
    });

  it('after the total is typed, the bill comes back filled in from the photo, and posts as read', async () => {
    const invoice = `CB-${randomUUID().slice(0, 5)}`;
    claude.script('bill', reading('600', invoice), reading('600', invoice));
    const s = {
      by: w.people.receiver,
      supplierId: w.suppliers.drinks,
      invoice,
      lines: [['Sweet lassi (bottle)', 12, 50]] as [string, number, number][],
    };
    const { documentId, revealed } = await startBill(s);
    expect(revealed).toMatchObject({
      kind: 'revealed',
      reader: 'on',
      prefill: { supplierId: w.suppliers.drinks, invoiceNo: { value: invoice }, totals: [60_000, 60_000] },
    });
    expect(await submitBill(detailsFor(s, documentId))).toMatchObject({ kind: 'posted' });
  });

  it("when the typed total differs from Claude's reading, the bill is questioned, and can be sent for the GM to check the paper", async () => {
    const invoice = `CB-${randomUUID().slice(0, 5)}`;
    claude.script('bill', reading('600', invoice), reading('600', invoice));
    const s = {
      by: w.people.receiver,
      supplierId: w.suppliers.drinks,
      invoice,
      typedTotal: 700,
      lines: [['Sweet lassi (bottle)', 14, 50]] as [string, number, number][],
    };
    const { documentId } = await startBill(s);
    const first = await submitBill(detailsFor(s, documentId));
    expect(first).toMatchObject({ kind: 'checked', outcome: { verdict: 'question' } });
    expect(await submitBill({ ...detailsFor(s, documentId), sendToReviewer: true })).toMatchObject({
      kind: 'exception',
      assignedRole: 'gm',
    });
  });

  it('with Claude unreachable, the receiver is told to type it, and the bill still goes through', async () => {
    claude.fail('bill', 529, 4);
    const s = {
      by: w.people.receiver,
      supplierId: w.suppliers.drinks,
      lines: [['Sweet lassi (bottle)', 2, 50]] as [string, number, number][],
    };
    const { documentId, revealed } = await startBill(s);
    expect(revealed).toMatchObject({ kind: 'revealed', reader: 'failed' });
    expect((await submitBill(detailsFor(s, documentId))).kind).toMatch(/posted|exception/);
  });
});
