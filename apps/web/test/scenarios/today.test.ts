import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '@kanjo/core';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { noticesOf, plusDays, today, waitingFor } from '../support/views';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { placeOrders, decideOrder, sentToSupplier } from '@/app/(app)/orders/actions';
import { sendCost, sendRequest } from '@/app/(app)/record/actions';
import { proposeSupplier } from '@/app/(app)/suppliers/actions';
import { propose } from '@/app/(app)/adjustments/actions';
import { saveBankBalance } from '@/app/(app)/reconcile/actions';
import { changeDueDate } from '@/app/(app)/payments/actions';
import { readAll } from '@/app/(app)/notifications/actions';
import { proposeLimits, signLimits } from '@/app/(app)/limits/actions';
import { closeTheDay, saveCashNote, saveCount, saveSalesReport, saveSlip } from '@/app/(app)/close/actions';
import TodayPage from '@/app/(app)/today/page';
import { closeState, type ReportInput } from '@/server/close';
import { rpc } from '@/server/db';
import { unreadCount } from '@/server/notifications';
import { activePolicy } from '@/server/policy';

// Today on a busy day: everything that happened lands in the right person's "waiting" list (the owner's, the GM's, the
// accountant's) and in nobody else's, the counts match exactly, and nobody is told about what they did themselves.
// And Today grades a cash difference by the limits the business signed, not by India's starting ones.

readerOffInThisFile();

let w: World;
beforeAll(async () => {
  w = world('Busy day');
  const order = (supplierId: string, item: string, qty: string) =>
    placeOrders({ forDate: today(), requestId: null, note: '', groups: [{ supplierId, items: [{ item, qty }] }] });

  await as(w.people.chef);
  await order(w.suppliers.veg, 'Tomatoes (crate)', '10'); // waits for the GM
  await as(w.people.gm);
  await order(w.suppliers.drinks, 'Soda (crate)', '4'); // waits for the owner
  // A delivery expected today: approved and sent.
  await as(w.people.owner);
  const sent = await order(w.suppliers.fish, 'Pomfret (kg)', '6');
  if (sent.kind === 'sent') await sentToSupplier(sent.orders[0]!.id, null, '');
  // Two stopped bills: one for the GM (12.5% up on the last price), one for the owner (no order, over ₹25,000).
  await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.veg, lines: [['Onions (bag)', 5, 1600]] });
  await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.veg, lines: [['Onions (bag)', 5, 1800]] });
  await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.drinks, lines: [['Whisky (case)', 2, 18000]] });
  // A bill due tomorrow.
  const { documentId } = await receiveBill({
    by: w.people.receiver,
    supplierId: w.suppliers.fish,
    lines: [['Prawns (kg)', 20, 450]],
  });
  await as(w.people.gm);
  await changeDueDate(documentId, plusDays(today(), 1), '');
  // Requests: the chef's for the GM, the GM's for the owner.
  await as(w.people.chef);
  await sendRequest({ kind: 'food', title: 'More basmati', details: '', estimate: '', neededBy: today() });
  await as(w.people.gm);
  await sendRequest({
    kind: 'maintenance',
    title: 'Fix the walk-in door',
    details: '',
    estimate: '',
    neededBy: today(),
  });
  // For the owner alone: a new supplier, a cost and an adjustment.
  await as(w.people.gm);
  await proposeSupplier({
    name: `Bandra Ice ${w.outlet.slice(0, 4)}`,
    phone: '',
    contact: '',
    supplies: 'Ice',
    terms: '0',
  });
  await sendCost({
    line: 'diesel 3000 cash',
    what: 'Diesel',
    amount: '3000',
    head: '6100',
    headSource: 'words',
    paidBy: 'cash',
  });
  await as(w.people.accountant);
  await propose('Card fee missed on Monday', [
    { account: '6700', supplierId: '', debit: '1500', credit: '' },
    { account: '1020', supplierId: '', debit: '', credit: '1500' },
  ]);
  // For the books: a bank balance that doesn't agree.
  await saveBankBalance(today(), '99,99,000', '');
});

const counts = async (role: 'owner' | 'gm' | 'accountant') => {
  const x = await waitingFor(w, role);
  return {
    orders: x.orders.length,
    bills: x.bills.length,
    billsElsewhere: x.billsElsewhere.length,
    requests: x.requests.length,
    deliveries: x.deliveries.length,
    suppliers: x.suppliers.length,
    costs: x.costs.length,
    adjustments: x.adjustments.length,
    differences: x.differences.length,
    due: x.due.length,
  };
};

describe('Today on a busy day', () => {
  it("the owner's list holds what only the owner decides, and knows what waits for the GM", async () => {
    expect(await counts('owner')).toEqual({
      orders: 1,
      bills: 1,
      billsElsewhere: 1,
      requests: 1,
      deliveries: 1,
      suppliers: 1,
      costs: 1,
      adjustments: 1,
      differences: 1,
      due: 1,
    });
  });

  it("the GM's list holds what the GM decides, and none of the owner's approvals", async () => {
    expect(await counts('gm')).toEqual({
      orders: 1,
      bills: 1,
      billsElsewhere: 1,
      requests: 1,
      deliveries: 1,
      suppliers: 0,
      costs: 0,
      adjustments: 0,
      differences: 0,
      due: 1,
    });
  });

  it("the accountant's list is the books' differences, not the GM's or the owner's decisions", async () => {
    expect(await counts('accountant')).toEqual({
      orders: 0,
      bills: 0,
      billsElsewhere: 0,
      requests: 0,
      deliveries: 0,
      suppliers: 0,
      costs: 0,
      adjustments: 0,
      differences: 1,
      due: 0,
    });
  });

  it('nobody is told about what they did themselves', async () => {
    // Every staff member receives, so the chef is told when someone else's order is confirmed: that is a delivery to take.
    const chef = (await noticesOf(w, 'chef')).filter((n) => n.title !== 'Order confirmed with the supplier');
    expect(chef.some((n) => /order|request/i.test(n.title))).toBe(false);
    const gm = await noticesOf(w, 'gm');
    expect(gm.some((n) => /supplier|cost/i.test(n.title))).toBe(false);
  });

  it('opening notifications marks them read; the owner viewing as someone leaves theirs unread', async () => {
    expect(await unreadCount(w.people.gm.id, w.outlet)).toBeGreaterThan(0);
    await as(w.people.owner, { viewAs: w.people.gm });
    await readAll();
    expect(await unreadCount(w.people.gm.id, w.outlet)).toBeGreaterThan(0);
    await as(w.people.gm);
    await readAll();
    expect(await unreadCount(w.people.gm.id, w.outlet)).toBe(0);
  });

  it('a decision clears it from the list it waited in', async () => {
    const [o] = (await waitingFor(w, 'gm')).orders;
    await as(w.people.gm);
    await decideOrder(o!.id, { action: 'approve', items: null, standing: null, note: '' });
    expect((await counts('gm')).orders).toBe(0);
  });
});

/** A day's POS report with no voids: ₹1,61,700 paid after ₹3,300 of discounts, ₹52,200 of it by card, ₹31,500 in cash. */
const REPORT: ReportInput = {
  source: 'typed',
  raw: '',
  gross: '1,65,000',
  discounts: '3,300',
  cgst: '3,850',
  sgst: '3,850',
  vat: '',
  service: '',
  covers: '142',
  bills: '58',
  card: '52,200',
  cash: '31,500',
  upi: '',
  transfer: '78,000',
  guestCredit: '',
  voids: [],
};

/** The props of every element in what a page returns, and of the elements inside those props. */
function* propsIn(node: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(node)) {
    for (const n of node) yield* propsIn(n);
    return;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const props = (node as { props: Record<string, unknown> }).props;
  yield props;
  for (const value of Object.values(props)) yield* propsIn(value);
}

/**
 * Today's "Cash difference" card for whoever is signed in: the figure on it and the note that grades it. The page is
 * called as the function it is, so what comes back is the tree it would render; nothing is rendered.
 */
async function cashCard() {
  const page = await TodayPage({ searchParams: Promise.resolve({}) });
  const card = [...propsIn(page)].find((p) => p.label === 'Cash difference');
  if (!card) return null;
  const figure = card.children as { props: { kobo: number } };
  const note = card.note as { props: { tone: string; children: unknown } };
  return { paise: figure.props.kobo, tone: note.props.tone, says: note.props.children };
}

describe('Today grades the cash by the limits the business signed', () => {
  it("a count ₹300 short is inside India's ₹500, but over the ₹100 this business signed: Today says the GM explains it", async () => {
    const c = world('Signed cash');
    const day = today();
    // The accountant proposes ₹100 from today and the owner signs: with both signatures it is in force today.
    const version = `policy-7.${Math.floor(Math.random() * 1000)}`;
    await as(c.people.accountant);
    expect(await proposeLimits(version, day, { cashTolerance: '₹100' }, 'Count to the rupee')).toEqual({ ok: true });
    await as(c.people.owner);
    expect(await signLimits(version)).toEqual({ ok: true });
    expect(await activePolicy(c.outlet)).toMatchObject({
      version,
      cashTolerance: 10_000,
      cashGmLimit: DEFAULT_POLICY.cashGmLimit,
    });
    expect(DEFAULT_POLICY.cashTolerance).toBe(50_000); // what Today would grade by if it ignored the signed limits

    // The GM closes the day with the cash ₹300 short. The close holds the day to ₹100 too, so the GM says why first.
    await as(c.people.gm);
    const fd = new FormData();
    fd.set('input', JSON.stringify(REPORT));
    fd.set('date', day);
    expect(await saveSalesReport(fd)).toMatchObject({ ok: true });
    expect(await saveSlip(day, '52,200')).toMatchObject({ ok: true });
    const expected = await rpc<number>('service', 'expected_cash', { p_outlet: c.outlet, p_date: day });
    expect(await saveCount(day, String((expected - 30_000) / 100))).toMatchObject({ ok: true, difference: -30_000 });
    expect((await closeState(c.people.gm.id, c.outlet, day)).gates.find((g) => g.key === 'cash')?.ok).toBe(false);
    expect(await saveCashNote(day, 'Change given wrongly on table 2')).toMatchObject({ ok: true });
    expect(await closeTheDay(day)).toMatchObject({ ok: true });

    // On Today, the GM's and the owner's: ₹300 short, graded against ₹100. By India's ₹500 it would be "Inside ±₹500".
    for (const who of [c.people.gm, c.people.owner]) {
      await as(who);
      expect(await cashCard(), who.name).toEqual({ paise: -30_000, tone: 'wait', says: 'The GM explains it' });
    }
  }, 60_000);
});
