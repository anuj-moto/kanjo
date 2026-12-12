import { beforeAll, describe, expect, it } from 'vitest';
import { makePin } from '@kanjo/core';
import { as, cookieJar, redirectOf, signedOut } from '../support/next';
import { world, type Person, type World } from '../support/world';
import { told } from '../support/views';
import { setOwnPin, signIn } from '@/app/actions';
import { setPinFor, signOutAll } from '@/app/(app)/people/actions';
import { getViewer } from '@/server/session';

// Signing in: an account type, a phone number and a 6-digit PIN. The type is checked only after the PIN is right, so a
// stranger learns nothing; five wrong PINs lock the account; a PIN the owner sets is temporary; and the owner can end
// anyone's sessions. Numbers are typed as people in India type them, without +91, with India picked.

let w: World;
beforeAll(() => {
  w = world('Sign-in');
});

/** The ten digits after +91, as typed. */
const national = (p: Person) => p.phone.slice(3);
const form = (type: string, phone: string, pin: string, country = 'IN') => {
  const fd = new FormData();
  fd.set('type', type);
  fd.set('phone', phone);
  fd.set('pin', pin);
  fd.set('country', country);
  return fd;
};
/** Signs in from a fresh device; returns where the app sent them, or the message it showed. */
async function signInAs(p: Person, type: string, pin = p.pin, phone = national(p), country = 'IN') {
  signedOut();
  let shown: unknown = null;
  const to = await redirectOf(async () => {
    shown = await signIn(null, form(type, phone, pin, country));
  });
  return to ?? shown;
}
const whoIsSignedIn = async () => (await getViewer())?.signedIn.id ?? null;

describe('Signing in', () => {
  it('each account type opens its own home: Owner and Manager on Today, Accountant on the books, Staff on Home', async () => {
    expect(await signInAs(w.people.owner, 'owner')).toBe('/today');
    expect(await whoIsSignedIn()).toBe(w.people.owner.id);
    expect(await signInAs(w.people.gm, 'gm')).toBe('/today');
    expect(await signInAs(w.people.accountant, 'accountant')).toBe('/ledgers');
    expect(await signInAs(w.people.receiver, 'staff')).toBe('/home');
  });

  it('a number typed with +91, with a leading 0, or with no country picked is the same Indian number', async () => {
    expect(await signInAs(w.people.owner, 'owner', w.people.owner.pin, w.people.owner.phone)).toBe('/today');
    expect(await signInAs(w.people.owner, 'owner', w.people.owner.pin, `0${national(w.people.owner)}`)).toBe('/today');
    expect(await signInAs(w.people.owner, 'owner', w.people.owner.pin, national(w.people.owner), '')).toBe('/today');
    expect(await whoIsSignedIn()).toBe(w.people.owner.id);
  });

  it("picking an account type the person doesn't hold is refused, and no one is signed in", async () => {
    expect(await signInAs(w.people.receiver, 'owner')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/isn.t set up as Owner/),
    });
    expect(cookieJar().has('kanjo_session')).toBe(false);
  });

  it('a wrong PIN and an unknown number get the same answer, so nobody learns which numbers have accounts', async () => {
    const wrong = await signInAs(w.people.gm, 'gm', w.people.gm.pin === '111111' ? '222222' : '111111');
    const unknown = await signInAs(w.people.gm, 'gm', w.people.gm.pin, '9099999999');
    expect(wrong).toEqual({ ok: false, message: 'That phone number or PIN is wrong.' });
    expect(unknown).toEqual(wrong);
  });

  it('five wrong PINs lock the account, even against the right PIN, and the owner is told', async () => {
    const bad = w.people.chef.pin === '111111' ? '222222' : '111111';
    for (let i = 0; i < 4; i++)
      expect(await signInAs(w.people.chef, 'staff', bad)).toMatchObject({
        ok: false,
        message: 'That phone number or PIN is wrong.',
      });
    const locked = {
      ok: false,
      message: expect.stringMatching(
        /^Too many wrong PINs\. Try again after .+, or ask the owner to reset your PIN\.$/,
      ),
    };
    expect(await signInAs(w.people.chef, 'staff', bad)).toMatchObject(locked);
    expect(await signInAs(w.people.chef, 'staff')).toMatchObject(locked);
    expect(await told(w, 'owner', /PIN|locked/i)).toBe(true);
  });

  it("a PIN the owner sets is temporary: the GM's old sessions end, and the GM must choose a PIN of their own before anything else", async () => {
    await as(w.people.gm);
    const gmCookie = cookieJar().get('kanjo_session');
    const temporary = makePin();
    await as(w.people.owner);
    expect(await setPinFor(w.people.gm.id, temporary)).toEqual({ ok: true });
    // The old cookie no longer opens anything.
    signedOut();
    cookieJar().set('kanjo_session', gmCookie!);
    expect(await getViewer()).toBeNull();

    expect(await signInAs(w.people.gm, 'gm', temporary)).toBe('/set-pin');
    const own = makePin();
    const fd = new FormData();
    fd.set('pin', own);
    fd.set('confirm', own);
    expect(await redirectOf(() => setOwnPin(null, fd))).toBe('/');
    expect(await signInAs(w.people.gm, 'gm', own)).toBe('/today');
    w.people.gm.pin = own;
  });

  it('the owner signs someone out on every device: their open session stops working', async () => {
    expect(await signInAs(w.people.accountant, 'accountant')).toBe('/ledgers');
    const cookie = cookieJar().get('kanjo_session')!;
    await as(w.people.owner);
    expect(await signOutAll(w.people.accountant.id)).toEqual({ ok: true });
    signedOut();
    cookieJar().set('kanjo_session', cookie);
    expect(await getViewer()).toBeNull();
  });

  it('a forged or tampered session cookie opens nothing', async () => {
    await as(w.people.receiver);
    const real = cookieJar().get('kanjo_session')!;
    cookieJar().set('kanjo_session', real.replace(w.people.receiver.id, w.people.owner.id));
    expect(await getViewer()).toBeNull();
  });
});
