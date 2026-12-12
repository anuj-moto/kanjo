import { beforeAll, describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { told, today, waitingFor } from '../support/views';
import {
  editSupplier,
  forgetName,
  judgeSupplier,
  nameSupplier,
  proposeSupplier,
  switchSupplier,
} from '@/app/(app)/suppliers/actions';
import { placeOrders } from '@/app/(app)/orders/actions';
import { supplierAliases, supplierDirectory } from '@/server/suppliers';
import { matches } from '@/lib/search';

// Suppliers: the GM can add one, but it waits for the owner; the owner's own are approved at once. The other names a
// supplier prints on its bills are kept so bills and searches find it, and a supplier switched off can't be ordered from.

let w: World;
beforeAll(() => {
  w = world('Suppliers');
});

const input = (name: string, terms = '7') => ({
  name,
  phone: '98200 45599',
  country: 'IN',
  contact: 'Meena',
  supplies: 'Spices',
  terms,
});
const find = async (name: string) =>
  (await supplierDirectory(w.people.owner.id, w.outlet)).find((s) => s.name === name);

describe('Suppliers', () => {
  it('a supplier the GM adds waits for the owner, who is told; once approved it can be ordered from', async () => {
    await as(w.people.gm);
    expect(await proposeSupplier(input('Dadar Spice House'))).toEqual({ ok: true, approval: 'pending' });
    const s = (await find('Dadar Spice House'))!;
    expect(s.phone).toBe('+919820045599'); // typed as a local number, kept with India's +91
    expect((await waitingFor(w, 'owner')).suppliers.map((x) => x.id)).toContain(s.id);
    expect(await told(w, 'owner', /supplier/i)).toBe(true);
    await as(w.people.owner);
    expect(await judgeSupplier(s.id, true, '')).toMatchObject({ ok: true });
    expect((await find('Dadar Spice House'))?.approval).toBe('approved');
    expect(await told(w, 'gm', /supplier/i)).toBe(true);
    await as(w.people.chef);
    expect(
      (
        await placeOrders({
          forDate: today(),
          requestId: null,
          note: '',
          groups: [{ supplierId: s.id, items: [{ item: 'Garam masala (kg)', qty: '2' }] }],
        })
      ).kind,
    ).toBe('sent');
  });

  it("a supplier still waiting can't be ordered from", async () => {
    await as(w.people.gm);
    await proposeSupplier(input('Andheri Packaging'));
    const s = (await find('Andheri Packaging'))!;
    await as(w.people.chef);
    expect(
      (
        await placeOrders({
          forDate: today(),
          requestId: null,
          note: '',
          groups: [{ supplierId: s.id, items: [{ item: 'Takeaway boxes', qty: '200' }] }],
        })
      ).kind,
    ).toBe('invalid');
  });

  it('turning a supplier down needs a reason', async () => {
    await as(w.people.gm);
    await proposeSupplier(input('Cousin Raju Meats'));
    const s = (await find('Cousin Raju Meats'))!;
    await as(w.people.owner);
    expect((await judgeSupplier(s.id, false, '')).ok).toBe(false);
    expect(await judgeSupplier(s.id, false, 'We buy meat from Al Kabeer')).toMatchObject({ ok: true });
    expect((await find('Cousin Raju Meats'))?.approval).toBe('rejected');
  });

  it("the owner's own supplier is approved at once; the same name twice, or odd payment terms, are refused", async () => {
    await as(w.people.owner);
    expect(await proposeSupplier(input('Vashi Charcoal'))).toEqual({ ok: true, approval: 'approved' });
    expect((await proposeSupplier(input('Vashi Charcoal'))).ok).toBe(false);
    expect((await proposeSupplier(input('Thane Ice', '400'))).ok).toBe(false);
  });

  it('a phone number that can’t be read is refused, never guessed', async () => {
    await as(w.people.owner);
    expect(await proposeSupplier({ ...input('Short Number Traders'), phone: '98200' })).toEqual({
      ok: false,
      message: 'The phone number looks wrong. Check the country code and the number.',
    });
  });

  it('the names a supplier prints on its bills are kept, and searching by one finds the supplier', async () => {
    await as(w.people.gm);
    expect(await nameSupplier(w.suppliers.veg, 'FFV Pvt Ltd')).toMatchObject({ ok: true });
    const aliases = await supplierAliases(w.people.gm.id, w.outlet);
    const alias = aliases.find((a) => a.alias === 'FFV Pvt Ltd')!;
    expect(alias.supplier_id).toBe(w.suppliers.veg);
    // The Suppliers search matches a supplier on its name or any name it prints, as the screen does.
    const directory = await supplierDirectory(w.people.gm.id, w.outlet);
    const found = directory.filter((s) =>
      [s.name, ...aliases.filter((a) => a.supplier_id === s.id).map((a) => a.alias)].some((t) => matches('ffv', t)),
    );
    expect(found.map((s) => s.id)).toEqual([w.suppliers.veg]);
    expect(await forgetName(alias.id)).toMatchObject({ ok: true });
    expect((await supplierAliases(w.people.gm.id, w.outlet)).some((a) => a.alias === 'FFV Pvt Ltd')).toBe(false);
  });

  it('the GM can update contact details and payment terms', async () => {
    await as(w.people.gm);
    expect(
      await editSupplier(w.suppliers.drinks, {
        ...input(w.supplierNames.drinks, '14'),
        contact: 'Farhan S.',
        supplies: 'Drinks and ice',
      }),
    ).toMatchObject({ ok: true });
    expect(await find(w.supplierNames.drinks)).toMatchObject({ contact_name: 'Farhan S.', payment_terms_days: 14 });
  });

  it("only the owner switches a supplier off; once off, it can't be ordered from, and switching back on restores it", async () => {
    await as(w.people.gm);
    expect((await switchSupplier(w.suppliers.fish, false)).ok).toBe(false);
    await as(w.people.owner);
    expect(await switchSupplier(w.suppliers.fish, false)).toMatchObject({ ok: true });
    await as(w.people.chef);
    const order = () =>
      placeOrders({
        forDate: today(),
        requestId: null,
        note: '',
        groups: [{ supplierId: w.suppliers.fish, items: [{ item: 'Pomfret (kg)', qty: '3' }] }],
      });
    expect((await order()).kind).toBe('invalid');
    await as(w.people.owner);
    await switchSupplier(w.suppliers.fish, true);
    await as(w.people.chef);
    expect((await order()).kind).toBe('sent');
  });

  it("the chef and the receiver don't manage suppliers", async () => {
    for (const p of [w.people.chef, w.people.receiver]) {
      await as(p);
      expect(await proposeSupplier(input('Nope Foods'))).toEqual({
        ok: false,
        message: 'Only the GM or the owner manages suppliers.',
      });
    }
  });
});
