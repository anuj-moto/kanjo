import { beforeAll, describe, expect, it } from 'vitest';
import { as, cookieJar, redirectOf } from '../support/next';
import { world, type World } from '../support/world';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { today } from '../support/views';
import { addOutletAction, saveOutletAction, switchOutlet } from '@/app/actions';
import { placeOrders } from '@/app/(app)/orders/actions';
import { outletDetails } from '@/server/outlets';
import { listOrders } from '@/server/orders';
import { entries, supplierBalances } from '@/server/books';
import { openExceptions } from '@/server/exceptions';
import { getViewer } from '@/server/session';

// Outlets: the owner adds a new restaurant with its details and moves to it; only the owner changes an outlet's details;
// and the people of one outlet see nothing of another's orders, bills or books.

readerOffInThisFile();

let a: World, b: World;
beforeAll(() => {
  a = world('Outlet A');
  b = world('Outlet B');
});

const details = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe('Outlets', () => {
  it('the owner adds an outlet with its details (an Indian phone number kept with +91) and is moved to it, as its owner', async () => {
    await as(a.people.owner);
    const name = `Juhu ${a.outlet.slice(0, 4)}`;
    const to = await redirectOf(() =>
      addOutletAction(
        null,
        details({
          name,
          kind: 'restaurant',
          address: '12 Juhu Tara Road',
          city: 'Juhu, Mumbai',
          phone: '98200 12345',
          phoneCountry: 'IN',
          seats: '80',
        }),
      ),
    );
    expect(to).toBe('/today');
    const v = (await getViewer())!;
    expect(v.outlet).toMatchObject({ name, city: 'Juhu, Mumbai' });
    expect(v.roles).toEqual(['owner']);
    expect(await outletDetails(a.people.owner.id, v.outlet!.id)).toMatchObject({
      kind: 'restaurant',
      address: '12 Juhu Tara Road',
      phone: '+919820012345',
      seats: 80,
    });
    // And back to the first outlet from the switcher.
    const back = new FormData();
    back.set('outletId', a.outlet);
    expect(await redirectOf(() => switchOutlet(back))).toBe('/');
    expect(cookieJar().get('kanjo_outlet')).toBe(a.outlet);
  });

  it('a wrong detail is refused in plain words, and the outlet is not added', async () => {
    await as(a.people.owner, { outlet: a.outlet });
    expect(await addOutletAction(null, details({ name: 'Worli', seats: 'lots' }))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Seats are a number/),
    });
    expect((await getViewer())!.outlets.some((o) => o.name === 'Worli')).toBe(false);
  });

  it('an FSSAI licence number is 14 digits (spaces as printed are fine) or empty; the outlet phone may be a landline', async () => {
    await as(a.people.owner, { outlet: a.outlet });
    expect(await saveOutletAction(null, details({ kind: 'restaurant', taxId: '1152 2001 0003' }))).toMatchObject({
      ok: false,
      message: 'An FSSAI licence number has 14 digits. Check it on the licence, or leave it empty.',
    });
    expect(
      await saveOutletAction(
        null,
        details({ kind: 'restaurant', taxId: '11522 0010 00321', phone: '022 2345 6789', phoneCountry: 'IN' }),
      ),
    ).toEqual({ ok: true });
    expect(await outletDetails(a.people.owner.id, a.outlet)).toMatchObject({
      tax_id: '11522001000321',
      phone: '+912223456789',
    });
  });

  it("the owner updates the outlet's details; the GM and the accountant can read them but not change them", async () => {
    // The owner now has two outlets, so they pick this one first, as with the switcher.
    await as(a.people.owner, { outlet: a.outlet });
    expect(
      await saveOutletAction(
        null,
        details({
          kind: 'bar',
          address: '5 Linking Road',
          city: 'Bandra West, Mumbai',
          hours: 'Every day, 12:00 to 01:00',
        }),
      ),
    ).toEqual({ ok: true });
    for (const p of [a.people.gm, a.people.accountant]) {
      expect(await outletDetails(p.id, a.outlet)).toMatchObject({ kind: 'bar', city: 'Bandra West, Mumbai' });
      await as(p);
      expect(await saveOutletAction(null, details({ city: 'Somewhere else' }))).toMatchObject({ ok: false });
    }
  });

  it("the GM and accountant of one outlet see nothing of another outlet's orders, bills or books", async () => {
    await as(b.people.chef);
    await placeOrders({
      forDate: today(),
      requestId: null,
      note: '',
      groups: [{ supplierId: b.suppliers.veg, items: [{ item: 'Tomatoes (crate)', qty: '9' }] }],
    });
    await receiveBill({ by: b.people.receiver, supplierId: b.suppliers.veg, lines: [['Tomatoes (crate)', 9, 900]] });
    expect((await listOrders(b.people.gm.id, b.outlet)).length).toBeGreaterThan(0);

    expect(await listOrders(a.people.gm.id, b.outlet)).toEqual([]);
    expect(await openExceptions(a.people.gm.id, b.outlet)).toEqual([]);
    expect(await entries({ personId: a.people.accountant.id }, b.outlet)).toEqual([]);
    expect(await supplierBalances({ personId: a.people.accountant.id }, b.outlet)).toEqual([]);
    // Nor can they move to it.
    await as(a.people.accountant);
    const f = new FormData();
    f.set('outletId', b.outlet);
    await redirectOf(() => switchOutlet(f));
    expect((await getViewer())!.outlet?.id).toBe(a.outlet);
  });
});
