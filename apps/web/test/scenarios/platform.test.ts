import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { makePin } from '@kanjo/core';
import { as, cookieJar, redirectOf, signedOut } from '../support/next';
import { psql } from '../support/stack';
import { serviceSelect } from '../support/rest';
import { sqlText, world, type World } from '../support/world';
import { sign } from '@/lib/signed-cookie';
import { OWNERS_SUPPORT, PRODUCT_NAME } from '@/lib/brand';
import {
  addOutletAction,
  createBusinessAction,
  newOwnerPinAction,
  platformSignIn,
  platformSignOut,
  saveSettingsAction,
  setStatusAction,
} from '@/app/platform/actions';
import { setOwnPin, signIn } from '@/app/actions';
import { PLATFORM_COOKIE, currentPlatformAdmin } from '@/server/platform/session';
import { businessDetail, listBusinesses } from '@/server/platform/businesses';
import { getViewer } from '@/server/session';

// The platform console: Kanjō's own team sets up each business (its first outlet and owner), changes its settings,
// adds outlets, suspends and reactivates it, and gives an owner a new temporary PIN. Only a platform admin, signed in to
// the console with their own cookie, gets in; a restaurant's people never do, whatever cookie they bring.
// Platform admins are written straight into the test stack (bootstrap_platform_admin is for an empty platform only).

interface Admin {
  id: string;
  name: string;
  phone: string;
  pin: string;
}

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
const issued = new Set<string>();
/** A new Indian mobile number as stored (+91 and ten digits, starting 7), not anyone's yet. */
function mobile(): string {
  for (;;) {
    const n = `+917${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    if (!issued.has(n)) {
      issued.add(n);
      return n;
    }
  }
}
function newAdmin(name: string): Admin {
  const a = { id: randomUUID(), name, phone: mobile(), pin: makePin() };
  psql(`
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      (${sqlText(a.id)}, ${sqlText(a.name)}, ${sqlText(a.phone)}, extensions.crypt(${sqlText(a.pin)}, extensions.gen_salt('bf', 4)), now());
    insert into public.platform_admins (person_id) values (${sqlText(a.id)});
  `);
  return a;
}
/** The console's cookie as sign-in sets it: `platform:<id>:<session version>:<issued at>`, signed; issued now unless moved. */
async function platformCookie(personId: string, issuedSecondsFromNow = 0): Promise<string> {
  const [p] = await serviceSelect<{ session_version: number }>(`people?select=session_version&id=eq.${personId}`);
  return sign(
    `platform:${personId}:${p?.session_version ?? 1}:${Math.floor(Date.now() / 1000) + issuedSecondsFromNow}`,
  );
}
/** Acts as this platform admin in the console: their console cookie and nothing else. */
async function asPlatform(a: Admin) {
  signedOut();
  cookieJar().set(PLATFORM_COOKIE, await platformCookie(a.id));
}
/** Signs in on the restaurant app's main sign-in as an owner; where it sent them, or the refusal. */
async function ownerSignIn(phone: string, pin: string) {
  signedOut();
  let refused: unknown = null;
  const to = await redirectOf(async () => {
    refused = await signIn(null, form({ phone: phone.slice(3), pin, country: 'IN', type: 'owner' }));
  });
  return to ?? refused;
}
const otherPin = (pin: string) => String((Number(pin) + 1) % 1_000_000).padStart(6, '0');

let admin: Admin;
let team: World;
const tag = randomUUID().slice(0, 4);
const businessName = `Spice Route ${tag}`;
const ownerPhone = mobile();
const ownPin = makePin();
let businessId = '';
let ownerId = '';

beforeAll(() => {
  admin = newAdmin('Meera (platform)');
  team = world('Platform team');
});

describe('Signing in to the console', () => {
  it('a platform admin signs in with phone number and PIN, and the console knows them by name', async () => {
    signedOut();
    expect(
      await redirectOf(() =>
        platformSignIn(null, form({ phone: admin.phone.slice(3), pin: admin.pin, country: 'IN' })),
      ),
    ).toBe('/platform');
    expect(cookieJar().get(PLATFORM_COOKIE)).toMatch(new RegExp(`^platform:${admin.id}:\\d+:\\d+\\.`));
    expect(await currentPlatformAdmin()).toEqual({ id: admin.id, name: admin.name });
  });

  it("a wrong PIN, or a restaurant owner's right one, is refused in the console's own words, and no cookie is set", async () => {
    signedOut();
    expect(
      await platformSignIn(null, form({ phone: admin.phone.slice(3), pin: otherPin(admin.pin), country: 'IN' })),
    ).toEqual({ ok: false, message: 'That phone number or PIN is wrong.' });
    expect(await platformSignIn(null, form({ phone: '9099999999', pin: admin.pin, country: 'IN' }))).toEqual({
      ok: false,
      message: 'That phone number or PIN is wrong.',
    });
    expect(
      await platformSignIn(
        null,
        form({ phone: team.people.owner.phone.slice(3), pin: team.people.owner.pin, country: 'IN' }),
      ),
    ).toEqual({
      ok: false,
      message: 'This account can’t open the platform. Restaurant teams sign in on the main sign-in page.',
    });
    expect(cookieJar().has(PLATFORM_COOKIE)).toBe(false);
  });

  it('signing out of the console ends its session', async () => {
    await asPlatform(admin);
    expect(await currentPlatformAdmin()).toMatchObject({ id: admin.id });
    expect(await redirectOf(() => platformSignOut())).toBe('/platform/login');
    expect(await currentPlatformAdmin()).toBeNull();
  });
});

describe('Setting up a business', () => {
  it('a new business needs its state, an Indian owner number of ten digits, and a number nobody has', async () => {
    await asPlatform(admin);
    const base = {
      name: businessName,
      legalName: '',
      gstin: '',
      state: 'Maharashtra',
      gstRate: '500',
      outletName: 'Spice Route Andheri',
      ownerName: 'Rohan Kapoor',
      ownerCountry: 'IN',
    };
    expect(await createBusinessAction(null, form({ ...base, state: '', ownerPhone: ownerPhone.slice(3) }))).toEqual({
      ok: false,
      message: 'Pick the state the business is registered in.',
    });
    expect(await createBusinessAction(null, form({ ...base, ownerPhone: '98765' }))).toEqual({
      ok: false,
      message: 'That phone number can’t be read. Check it and try again.',
    });
    expect(await createBusinessAction(null, form({ ...base, ownerPhone: '+91 98765 4321' }))).toEqual({
      ok: false,
      message: 'An Indian number has 10 digits after +91, like 98765 43210.',
    });
    // Someone in another business already has this number: refused without naming them or their business.
    expect(await createBusinessAction(null, form({ ...base, ownerPhone: team.people.chef.phone.slice(3) }))).toEqual({
      ok: false,
      message: "That phone number can't be used for a new account. Check it or use another.",
    });
    expect((await listBusinesses()).some((b) => b.name === businessName)).toBe(false);
  });

  it("the admin sets up a business with its first outlet and owner; the owner's temporary PIN is shown once and lets them in to choose their own", async () => {
    await asPlatform(admin);
    const r = await createBusinessAction(
      null,
      form({
        name: businessName,
        legalName: 'Spice Route Hospitality Pvt Ltd',
        gstin: '',
        state: 'Maharashtra',
        gstRate: '500',
        outletName: 'Spice Route Andheri',
        ownerName: 'Rohan Kapoor',
        ownerPhone: ownerPhone.slice(3),
        ownerCountry: 'IN',
      }),
    );
    expect(r).toMatchObject({
      ok: true,
      businessName,
      ownerName: 'Rohan Kapoor',
      ownerPhone: `+91 ${ownerPhone.slice(3, 8)} ${ownerPhone.slice(8)}`,
      pin: expect.stringMatching(/^\d{6}$/),
    });
    if (!r.ok) return;
    businessId = r.businessId;
    expect((await listBusinesses()).find((b) => b.id === businessId)).toMatchObject({
      name: businessName,
      status: 'active',
      outlets: 1,
    });
    const d = (await businessDetail(businessId))!;
    expect(d.business).toMatchObject({
      name: businessName,
      legal_name: 'Spice Route Hospitality Pvt Ltd',
      state: 'Maharashtra',
      gst_rate_bp: 500,
      status: 'active',
    });
    expect(d.outlets).toEqual([expect.objectContaining({ name: 'Spice Route Andheri', sales_source: 'pos_report' })]);
    expect(d.owners).toEqual([
      expect.objectContaining({
        name: 'Rohan Kapoor',
        phone: ownerPhone,
        live: true,
        temporaryPin: true,
        outlets: ['Spice Route Andheri'],
      }),
    ]);
    ownerId = d.owners[0]!.id;

    // The owner signs in on the main sign-in with the temporary PIN, is asked for their own, and lands in their business.
    expect(await ownerSignIn(ownerPhone, r.pin)).toBe('/set-pin');
    expect(await getViewer()).toMatchObject({
      mustChangePin: true,
      roles: ['owner'],
      business: { id: businessId, name: businessName },
      outlet: { name: 'Spice Route Andheri' },
    });
    expect(await redirectOf(() => setOwnPin(null, form({ pin: ownPin, confirm: ownPin })))).toBe('/');
    expect(await ownerSignIn(ownerPhone, ownPin)).toBe('/today');
    expect((await getViewer())?.mustChangePin).toBe(false);
  });

  it('settings: a service charge and a discount limit are required, a GSTIN must be of the state picked, and saved settings show', async () => {
    await asPlatform(admin);
    const base = {
      business: businessId,
      name: businessName,
      legalName: 'Spice Route Hospitality Pvt Ltd',
      gstin: '',
      state: 'Maharashtra',
      gstRate: '500',
      address: '14 Andheri Kurla Road, Mumbai',
    };
    expect(await saveSettingsAction(null, form({ ...base, serviceCharge: '', discountLimit: '1,000' }))).toEqual({
      ok: false,
      message: 'Give a service charge (0 for none).',
    });
    expect(await saveSettingsAction(null, form({ ...base, serviceCharge: '5', discountLimit: '' }))).toEqual({
      ok: false,
      message: 'Give a discount limit (₹0 means every discount needs the owner).',
    });
    expect(
      await saveSettingsAction(
        null,
        form({ ...base, gstin: '29ABCDE1234F1ZW', serviceCharge: '5', discountLimit: '1,000' }),
      ),
    ).toEqual({
      ok: false,
      message: 'That GSTIN is registered in Karnataka, not Maharashtra. Check the GSTIN or the state.',
    });
    expect(await saveSettingsAction(null, form({ ...base, serviceCharge: '7.5', discountLimit: '1,500' }))).toEqual({
      ok: true,
    });
    expect((await businessDetail(businessId))!.business).toMatchObject({
      address: '14 Andheri Kurla Road, Mumbai',
      service_charge_bp: 750,
      discount_limit_kobo: 150_000,
    });
  });

  it("another outlet's name must be new within the business, and the owner owns it from today", async () => {
    await asPlatform(admin);
    expect(await addOutletAction(null, form({ business: businessId, name: 'Spice Route Bandra' }))).toEqual({
      ok: true,
    });
    expect(await addOutletAction(null, form({ business: businessId, name: 'spice route bandra' }))).toEqual({
      ok: false,
      message: 'There is already an outlet called Spice Route Bandra.',
    });
    expect(await addOutletAction(null, form({ business: businessId, name: 'X' }))).toEqual({
      ok: false,
      message: 'Give the outlet a name of 2 to 60 characters.',
    });
    const d = (await businessDetail(businessId))!;
    expect(d.outlets.map((o) => o.name)).toEqual(['Spice Route Andheri', 'Spice Route Bandra']);
    expect([...d.owners[0]!.outlets].sort()).toEqual(['Spice Route Andheri', 'Spice Route Bandra']);
    // Another business may have an outlet of the same name: names are unique within a business only.
    expect(await addOutletAction(null, form({ business: team.business, name: 'Spice Route Bandra' }))).toEqual({
      ok: true,
    });
  });
});

describe('Suspending, reactivating and resetting an owner', () => {
  it('suspending needs a reason; while suspended nobody in the business can sign in or see anything; reactivating lets them back', async () => {
    expect(await ownerSignIn(ownerPhone, ownPin)).toBe('/today');
    const session = cookieJar().get('kanjo_session')!;

    await asPlatform(admin);
    expect(await setStatusAction(businessId, 'suspended', '')).toEqual({
      ok: false,
      message: 'Say why the business is being suspended.',
    });
    expect(await setStatusAction(businessId, 'suspended', 'no')).toEqual({
      ok: false,
      message: 'Say a little more about why.',
    });
    expect(await setStatusAction(businessId, 'suspended', 'Subscription unpaid since October')).toEqual({ ok: true });
    expect(await setStatusAction(businessId, 'suspended', 'Still unpaid')).toEqual({
      ok: false,
      message: 'This business is already suspended.',
    });
    expect((await businessDetail(businessId))!.business).toMatchObject({
      status: 'suspended',
      suspended_reason: 'Subscription unpaid since October',
    });

    // The session the owner already had sees nothing now, and a new sign-in is refused.
    signedOut();
    cookieJar().set('kanjo_session', session);
    expect(await getViewer()).toMatchObject({
      paused: true,
      outlet: null,
      outlets: [],
      roles: [],
      business: { id: businessId },
    });
    // Staff ask the owner; the owner is told to contact us (with the support contact when one is set).
    expect(await ownerSignIn(ownerPhone, ownPin)).toEqual({
      ok: false,
      message: `This restaurant’s access is paused. Ask the owner. ${OWNERS_SUPPORT}`,
    });
    expect(OWNERS_SUPPORT).toMatch(new RegExp(`^Owners: contact ${PRODUCT_NAME} support( at .+)?\\.$`));
    // Another business carries on as before.
    await as(team.people.owner);
    expect(await getViewer()).toMatchObject({ paused: false, outlet: { id: team.outlet } });

    await asPlatform(admin);
    expect(await setStatusAction(businessId, 'active', '')).toEqual({ ok: true });
    signedOut();
    cookieJar().set('kanjo_session', session);
    expect(await getViewer()).toMatchObject({ paused: false, business: { id: businessId }, roles: ['owner'] });
    expect(await ownerSignIn(ownerPhone, ownPin)).toBe('/today');
  });

  it("a new temporary PIN for the business's owner ends their sessions, and the old PIN no longer works; only that business's owners get one", async () => {
    expect(await ownerSignIn(ownerPhone, ownPin)).toBe('/today');
    const session = cookieJar().get('kanjo_session')!;

    await asPlatform(admin);
    expect(await newOwnerPinAction(businessId, team.people.owner.id)).toEqual({
      ok: false,
      message: 'That person isn’t an owner of this business.',
    });
    const r = await newOwnerPinAction(businessId, ownerId);
    expect(r).toMatchObject({ ok: true, pin: expect.stringMatching(/^\d{6}$/) });
    if (!r.ok) return;

    signedOut();
    cookieJar().set('kanjo_session', session);
    expect(await getViewer()).toBeNull();
    expect(await ownerSignIn(ownerPhone, ownPin)).toEqual({ ok: false, message: 'That phone number or PIN is wrong.' });
    expect(await ownerSignIn(ownerPhone, r.pin)).toBe('/set-pin');
  });

  it("every change the console made is in the business's record, with the admin's name", async () => {
    await asPlatform(admin);
    const events = (await businessDetail(businessId))!.events;
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'create_business',
        'update_business_settings',
        'platform_add_outlet',
        'set_business_status',
        'platform_set_pin',
      ]),
    );
    expect(events.filter((e) => e.action === 'set_business_status')).toHaveLength(2);
    expect(events.every((e) => e.by === admin.name)).toBe(true);
  });
});

describe('Who gets into the console', () => {
  it('nobody without a console session: no cookie, a restaurant owner, or a cookie carrying a restaurant session', async () => {
    signedOut();
    expect(await redirectOf(() => createBusinessAction(null, form({ name: 'Sneaky Foods' })))).toBe('/platform/login');
    await as(team.people.owner);
    expect(await redirectOf(() => setStatusAction(team.business, 'suspended', 'Trying it on'))).toBe('/platform/login');
    expect(await redirectOf(() => newOwnerPinAction(team.business, team.people.owner.id))).toBe('/platform/login');
    // The restaurant session's own signed value, put under the console's cookie name: not a console session.
    cookieJar().set(PLATFORM_COOKIE, cookieJar().get('kanjo_session')!);
    expect(await currentPlatformAdmin()).toBeNull();
    expect(
      (await serviceSelect<{ status: string }>(`businesses?select=status&id=eq.${team.business}`))[0]!.status,
    ).toBe('active');
  });

  it('a console cookie is refused when its person is no platform admin, it is over 8 hours old or from the future, it is badly signed, or the admin was removed', async () => {
    signedOut();
    cookieJar().set(PLATFORM_COOKIE, await platformCookie(team.people.owner.id));
    expect(await currentPlatformAdmin()).toBeNull();
    cookieJar().set(PLATFORM_COOKIE, await platformCookie(admin.id, -(8 * 3600 + 60)));
    expect(await currentPlatformAdmin()).toBeNull();
    cookieJar().set(PLATFORM_COOKIE, await platformCookie(admin.id, 10 * 60));
    expect(await currentPlatformAdmin()).toBeNull();
    const good = await platformCookie(admin.id);
    cookieJar().set(PLATFORM_COOKIE, `${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}`); // one character of the signature changed
    expect(await currentPlatformAdmin()).toBeNull();
    // Just inside the limits: issued 7 hours 59 minutes ago, or a few minutes ahead of this server's clock.
    cookieJar().set(PLATFORM_COOKIE, await platformCookie(admin.id, -(8 * 3600 - 60)));
    expect(await currentPlatformAdmin()).toMatchObject({ id: admin.id });
    cookieJar().set(PLATFORM_COOKIE, await platformCookie(admin.id, 4 * 60));
    expect(await currentPlatformAdmin()).toMatchObject({ id: admin.id });

    // An admin removed from the platform is out at once, even with a fresh cookie.
    const gone = newAdmin('Arif (platform, leaving)');
    await asPlatform(gone);
    expect(await currentPlatformAdmin()).toMatchObject({ id: gone.id });
    psql(`delete from public.platform_admins where person_id = ${sqlText(gone.id)};`);
    expect(await currentPlatformAdmin()).toBeNull();
    expect(
      await redirectOf(() => addOutletAction(null, form({ business: businessId, name: 'Spice Route Powai' }))),
    ).toBe('/platform/login');
  });
});
