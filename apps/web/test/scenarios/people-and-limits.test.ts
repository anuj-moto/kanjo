import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { sqlText, world, type Person, type World } from '../support/world';
import { psql } from '../support/stack';
import { serviceSelect } from '../support/rest';
import { plain } from '../support/names';
import { plusDays, today } from '../support/views';
import { changeDuties, endAccess, newPerson, restoreAccess } from '@/app/(app)/people/actions';
import { proposeLimits, signLimits } from '@/app/(app)/limits/actions';
import { decideOrder, placeOrders } from '@/app/(app)/orders/actions';
import { closeTheDay, saveSlip } from '@/app/(app)/close/actions';
import { changeDueDate, paySupplier } from '@/app/(app)/payments/actions';
import { sendCost, sendRequest, sendSpend } from '@/app/(app)/record/actions';
import { markRequestDone } from '@/app/(app)/requests/actions';
import { payBack, sendCostOn } from '@/app/(app)/costs/actions';
import { propose } from '@/app/(app)/adjustments/actions';
import { proposeSupplier } from '@/app/(app)/suppliers/actions';
import { resolveException } from '@/app/(app)/exceptions/actions';
import { addOutletAction, saveOutletAction, setOwnPin } from '@/app/actions';
import { listOrders } from '@/server/orders';
import { peopleAt } from '@/server/people';
import { activePolicy, listPolicies } from '@/server/policy';
import { getViewer } from '@/server/session';

// People and limits: the owner adds people and decides what each may do; switching someone off ends their access that
// minute; the owner viewing the app as someone can look but never change anything; and new money limits need both the
// owner's and the accountant's signatures before they apply.

let w: World;
beforeAll(() => {
  w = world('People');
});

/** A new Indian mobile number as typed (ten digits, no +91), not used by anyone yet. */
const mobile = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

describe('People', () => {
  it('the owner adds a GM by their Indian mobile number, who can then work as the GM at this outlet', async () => {
    await as(w.people.owner);
    const typed = mobile();
    expect(await newPerson('Arjun Mehta', 'gm', [], '', typed, 'IN')).toEqual({ ok: true });
    const row = (await peopleAt(w.outlet)).find((p) => p.people?.display_name === 'Arjun Mehta')!;
    expect(row).toMatchObject({ role: 'gm', active_to: null, ended_at: null, people: { phone: `+91${typed}` } });
    await as({ id: row.person_id, name: 'Arjun Mehta', phone: `+91${typed}`, pin: '', role: 'gm' });
    expect(await getViewer()).toMatchObject({ roles: ['gm'], outlet: { id: w.outlet } });
  });

  it('only the owner adds people, nobody can be made an owner, and staff duties are only receiving and ordering', async () => {
    await as(w.people.gm);
    expect(await newPerson('Sunita', 'staff', ['receiving'], '', '', '')).toEqual({
      ok: false,
      message: 'Only the owner manages people.',
    });
    await as(w.people.owner);
    expect((await newPerson('Second owner', 'owner', [], '', '', '')).ok).toBe(false);
    expect((await newPerson('Cleaner', 'staff', ['paying'], '', '', '')).ok).toBe(false);
  });

  it('a number already on this team is refused by the name of whoever has it', async () => {
    await as(w.people.owner);
    const r = await newPerson('Same number', 'staff', ['receiving'], '', w.people.chef.phone.slice(3), 'IN');
    // The database names the person without the role in brackets: "Sanjay (head chef)" is "Sanjay".
    expect(r).toEqual({ ok: false, message: `${plain(w.people.chef)} already uses that phone number.` });
  });

  it('every staff member orders and receives: changing their duties never takes either away', async () => {
    const order = () =>
      placeOrders({
        forDate: today(),
        requestId: null,
        note: '',
        groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Lemons (kg)', qty: '3' }] }],
      });
    await as(w.people.receiver);
    expect((await order()).kind).toBe('sent');
    await as(w.people.owner);
    expect(await changeDuties(w.people.receiver.id, [])).toEqual({ ok: true });
    const [m] = await serviceSelect<{ duties: string[] }>(
      `memberships?select=duties&person_id=eq.${w.people.receiver.id}&outlet_id=eq.${w.outlet}`,
    );
    expect(m?.duties).toEqual(['ordering', 'receiving']);
    await as(w.people.receiver);
    expect((await order()).kind).toBe('sent');
  });

  it('switching someone off ends their access that minute: they see nothing; switching them back on restores it', async () => {
    await as(w.people.owner);
    expect((await endAccess(w.people.chef.id, 'No')).ok).toBe(false); // a reason is needed
    expect(await endAccess(w.people.chef.id, 'Left for another restaurant')).toEqual({ ok: true });
    await as(w.people.chef);
    expect((await getViewer())?.outlet).toBeNull();
    expect(await listOrders(w.people.chef.id, w.outlet)).toEqual([]);
    await as(w.people.owner);
    expect(await restoreAccess(w.people.chef.id, 'Came back')).toEqual({ ok: true });
    await as(w.people.chef);
    expect((await getViewer())?.outlet?.id).toBe(w.outlet);
  });

  it("the owner can't switch themselves off", async () => {
    await as(w.people.owner);
    expect((await endAccess(w.people.owner.id, 'Testing myself')).ok).toBe(false);
  });
});

describe('Viewing the app as someone else', () => {
  it('the owner viewing as the GM sees the GM’s screens, and every change they try is refused', async () => {
    await as(w.people.gm);
    const o = await placeOrders({
      forDate: today(),
      requestId: null,
      note: '',
      groups: [{ supplierId: w.suppliers.fish, items: [{ item: 'Surmai (kg)', qty: '6' }] }],
    });
    const orderId = o.kind === 'sent' ? o.orders[0]!.id : 0;
    await as(w.people.owner, { viewAs: w.people.gm });
    const v = (await getViewer())!;
    expect(v).toMatchObject({
      readOnly: true,
      person: { id: w.people.gm.id },
      signedIn: { id: w.people.owner.id },
      roles: ['gm'],
    });

    const fd = (entries: Record<string, string>) => {
      const f = new FormData();
      for (const [k, x] of Object.entries(entries)) f.set(k, x);
      return f;
    };
    const attempts: [string, () => Promise<unknown>][] = [
      ['decide an order', () => decideOrder(orderId, { action: 'approve', items: null, standing: null, note: '' })],
      [
        'place an order',
        () =>
          placeOrders({
            forDate: today(),
            requestId: null,
            note: '',
            groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Mint', qty: '1' }] }],
          }),
      ],
      [
        'pay a supplier',
        () =>
          paySupplier(
            fd({ key: randomUUID(), supplierId: w.suppliers.veg, method: 'bank', reference: 'X1', allocations: '[]' }),
          ),
      ],
      ['set a due date', () => changeDueDate(1, today(), '')],
      ['enter the card slip', () => saveSlip(today(), '1000')],
      ['close the day', () => closeTheDay(today())],
      [
        'record a cost',
        () =>
          sendCost({
            line: 'diesel 1000 cash',
            what: 'Diesel',
            amount: '1000',
            head: '6100',
            headSource: 'words',
            paidBy: 'cash',
          }),
      ],
      [
        'make a request',
        () => sendRequest({ kind: 'other', title: 'Anything', details: '', estimate: '', neededBy: today() }),
      ],
      [
        'hand in a spend',
        () =>
          sendSpend(fd({ what: 'Cloths', amount: '100', head: '6800', paidBy: 'staff', spentOn: today(), note: '' })),
      ],
      ['mark a request done', () => markRequestDone(fd({ id: '1', spent: 'no', note: '' }))],
      ['send a cost on', () => sendCostOn(1, 'Please look')],
      ['pay staff back', () => payBack(1, 'cash')],
      ['propose an adjustment', () => propose('A correction here', [])],
      [
        'add a supplier',
        () => proposeSupplier({ name: 'Viewed Foods', phone: '', contact: '', supplies: '', terms: '' }),
      ],
      ['act on a bill', () => resolveException(1, 'accept', 'Fine')],
      ['add a person', () => newPerson('Someone', 'staff', ['receiving'], '', '', '')],
      ['change the limits', () => proposeLimits('policy-7.1', plusDays(today(), 400), {}, '')],
      ['add an outlet', () => addOutletAction(null, fd({ name: 'Viewed outlet' }))],
      ["change the outlet's details", () => saveOutletAction(null, fd({ city: 'Mumbai' }))],
      ['change a PIN', () => setOwnPin(null, fd({ old: '000000', pin: '481592', confirm: '481592' }))],
    ];
    for (const [what, attempt] of attempts) {
      const r = (await attempt()) as { ok?: boolean; kind?: string };
      expect(r.ok === false || r.kind === 'invalid', `viewing as the GM, the owner could ${what}`).toBe(true);
    }
  });
});

describe('Money limits', () => {
  const version = `policy-9.${Math.floor(Math.random() * 1000)}`;
  const from = plusDays(today(), 365); // a year ahead, so no other scenario's checks change

  it('new limits proposed by the accountant need the owner’s signature too, and apply from their start date only', async () => {
    await as(w.people.accountant);
    expect(
      await proposeLimits(
        version,
        from,
        { noOrderLimit: '1,50,000', cashTolerance: '₹750', unitPriceTolerancePct: '12', majorAmount: '7,500' },
        'Prices are rising',
      ),
    ).toEqual({ ok: true });
    expect((await activePolicy(w.outlet, from)).version).not.toBe(version); // one signature isn't enough
    expect((await signLimits(version)).ok).toBe(false); // and the proposer can't sign twice
    await as(w.people.owner);
    expect(await signLimits(version)).toEqual({ ok: true });
    expect(await activePolicy(w.outlet, from)).toMatchObject({
      version,
      noOrderLimit: 15_000_000,
      cashTolerance: 75_000,
      unitPriceTolerancePct: 12,
      majorAmount: 750_000,
    });
    expect((await activePolicy(w.outlet)).version).not.toBe(version);
    expect((await listPolicies(w.people.owner.id)).find((p) => p.version === version)?.signed_by).toHaveLength(2);
  });

  it('until then the India defaults apply: a ₹25,000 bill without an order, ₹500 of cash, ₹2,000 for the GM, ₹5,000 before the owner decides', async () => {
    expect(await activePolicy(w.outlet)).toMatchObject({
      noOrderLimit: 2_500_000,
      cashTolerance: 50_000,
      cashGmLimit: 200_000,
      cutoffHour: 6,
      lockHour: 11,
      majorAmount: 500_000,
    });
    expect(psql(`select public.policy_value(${sqlText(w.outlet)}, 'majorAmount')`)).toBe('500000');
  });

  it("limits that contradict each other are refused, an amount must be in rupees, and the GM can't change limits", async () => {
    await as(w.people.owner);
    expect(
      (await proposeLimits(`${version}1`, from, { unitPriceTolerancePct: '20', ownerApprovalPricePct: '15' }, '')).ok,
    ).toBe(false);
    expect(await proposeLimits(`${version}3`, from, { noOrderLimit: '12.5' }, '')).toEqual({
      ok: false,
      message: 'Biggest bill without an order: enter an amount in rupees, like 25,000.',
    });
    await as(w.people.gm);
    expect(await proposeLimits(`${version}2`, from, {}, '')).toEqual({
      ok: false,
      message: 'Only the owner or the accountant changes the limits.',
    });
  });
});

export type { Person };
