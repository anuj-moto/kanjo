import { countryOf, makePin, normalizePhone, pinProblem } from '@kanjo/core';
import { clock } from '../components/kanjo/format';
import { ACCOUNT_HOME, ACCOUNT_LABEL, staffHome, type AccountType } from '../lib/account-types';
import { OWNERS_SUPPORT } from '../lib/brand';
import { today, withinDates, type AccessDates } from './dates';
import { DbError, rpc, select } from './db';
import { startSession } from './session';

// Signing in with a phone number and a PIN. The database checks the PIN against its bcrypt hash, counts wrong tries and
// locks the account after five; this file only turns its answers into words and starts the session.

export type SignInResult = { ok: true; mustChangePin: boolean; home: string } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

/**
 * Phone number and PIN, and the account type they picked. The type is checked only once the PIN is right, so a wrong
 * guess at someone's number learns nothing; it never grants anything, it only has to match a role they hold today.
 */
export async function signInWithPin(
  phoneTyped: string,
  pin: string,
  country = '',
  type: AccountType | null = null,
): Promise<SignInResult> {
  const phone = normalizePhone(phoneTyped, countryOf(country).dial);
  // The same words for an unknown number and a wrong PIN, so the form never tells anyone which numbers have accounts.
  const wrong: SignInResult = { ok: false, message: 'That phone number or PIN is wrong.' };
  if (!phone || !/^\d{6}$/.test(pin)) return wrong;
  const r = await rpc<{
    ok: boolean;
    reason?: 'wrong' | 'locked' | 'no_access' | 'suspended';
    until?: string;
    person_id?: string;
    business_id?: string;
    temporary?: boolean;
  }>('service', 'sign_in_with_pin', { p_phone: phone, p_pin: pin });
  if (!r.ok) {
    if (r.reason === 'locked')
      return {
        ok: false,
        message: `Too many wrong PINs. Try again after ${clock(r.until!)}, or ask the owner to reset your PIN.`,
      };
    if (r.reason === 'suspended')
      return { ok: false, message: `This restaurant’s access is paused. Ask the owner. ${OWNERS_SUPPORT}` };
    if (r.reason === 'no_access') return { ok: false, message: 'This account has no access any more. Ask the owner.' };
    return wrong;
  }
  let outletId: string | undefined;
  let home = type ? ACCOUNT_HOME[type] : '/';
  if (type) {
    const day = today();
    // Only outlets of the business the database signed them in to.
    const inBusiness = r.business_id ? `&outlets.business_id=eq.${encodeURIComponent(r.business_id)}` : '';
    // `!inner`: every row comes with its outlet, and only outlets of that business when it is known.
    const rows = await select<
      AccessDates & {
        outlet_id: string;
        duties: string[];
        outlets: { name: string; business_id: string; sales_source: string };
      }
    >(
      'service',
      `memberships?select=outlet_id,duties,active_from,active_to,ended_at,outlets!inner(name,business_id,sales_source)&person_id=eq.${r.person_id}&role=eq.${type}${inBusiness}`,
    );
    const held = rows.filter((m) => withinDates(m, day)).sort((a, b) => a.outlets.name.localeCompare(b.outlets.name));
    if (!held.length)
      return {
        ok: false,
        message: `This number isn’t set up as ${ACCOUNT_LABEL[type]}. Pick the account type that matches your access.`,
      };
    outletId = held[0]!.outlet_id;
    // Staff at an outlet that runs tables open where their duty is: a waiter on the Floor, a cook at the Station.
    if (type === 'staff') home = staffHome(held[0]!.duties, held[0]!.outlets.sales_source);
  }
  await startSession(r.person_id!, null, { type: type ?? undefined, outletId });
  return { ok: true, mustChangePin: !!r.temporary, home };
}

export type ActResult = { ok: true } | { ok: false; message: string };

/** The person's own new PIN: after a temporary one (no old PIN asked, they just used it), or a change (old PIN asked). */
export async function choosePin(
  personId: string,
  newPin: string,
  confirm: string,
  oldPin: string | null,
): Promise<ActResult> {
  const problem = pinProblem(newPin);
  if (problem) return { ok: false, message: problem };
  if (newPin !== confirm) return { ok: false, message: 'The two PINs aren’t the same.' };
  try {
    if (oldPin === null)
      await rpc('service', 'set_pin', { p_person: personId, p_by: personId, p_pin: newPin, p_temporary: false });
    else await rpc('service', 'change_pin', { p_person: personId, p_old: oldPin, p_new: newPin });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** The owner sets a temporary PIN on someone's account; they pick their own at their next sign-in. Their sessions end. */
export async function setTemporaryPin(by: string, person: string, pin: string): Promise<ActResult> {
  const problem = pinProblem(pin);
  if (problem) return { ok: false, message: problem };
  try {
    await rpc('service', 'set_pin', { p_person: person, p_by: by, p_pin: pin, p_temporary: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** A random temporary PIN from the server's secure random source. */
export const temporaryPin = () => makePin((n) => crypto.getRandomValues(new Uint32Array(1))[0]! % n);
