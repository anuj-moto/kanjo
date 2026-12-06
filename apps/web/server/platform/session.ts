import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { countryOf, normalizePhone } from '@ki/core';
import { clock } from '../../components/ki/format';
import { sign, unsign } from '../../lib/signed-cookie';
import type { SignInResult } from '../auth';
import { rpc, select } from '../db';
import { UUID } from '../session';

// The platform console's own sign-in, apart from any restaurant's. Its session is the cookie `ki_platform`: the signed
// value `platform:<person id>:<session version>:<issued at, unix seconds>`, sent only to /platform, never to scripts
// (httpOnly) and never with a request that starts on another site (sameSite strict). It lasts 8 hours, and the server
// holds it to that itself: the browser's expiry alone doesn't end a copied cookie. Every page and action of the console
// starts with requirePlatformAdmin(), which also checks in the database that the person is still a platform admin.

export const PLATFORM_COOKIE = 'ki_platform';
const MAX_AGE_SECONDS = 8 * 60 * 60;
/** How far ahead of this server's clock an issue time may be (another server's clock running fast). */
const CLOCK_SKEW_SECONDS = 5 * 60;
const session = { httpOnly: true, sameSite: 'strict' as const, path: '/platform', secure: process.env.NODE_ENV === 'production', maxAge: MAX_AGE_SECONDS };
const SESSION_VALUE = /^platform:([0-9a-f-]{36}):(\d{1,9}):(\d{1,12})$/i;
const nowSeconds = () => Math.floor(Date.now() / 1000);

export interface PlatformAdmin { id: string; name: string }

/** The same words for an unknown number and a wrong PIN, so the page never says which numbers have accounts. */
const WRONG = 'That phone number or PIN is wrong.';
const BROKEN = 'Something went wrong. Try again.';

/** sign_in_platform's answer: `{ok, reason?, until?, person_id, session_version}`, reasons wrong, locked and not_admin. */
type Answer = { ok?: boolean; reason?: string; until?: string; person_id?: string; session_version?: number } | null;

/**
 * sign_in_platform's refusal in words. This page is open to anyone, so it never shows the database's own text: a
 * reason it doesn't know gets the wrong-PIN words.
 */
function refusal(r: Answer): string {
  switch (r?.reason) {
    case 'locked': return r?.until ? `Too many wrong PINs. Try again after ${clock(r.until)}.` : 'Too many wrong PINs. Try again later.';
    case 'not_admin': return 'This account can’t open the platform. Restaurant teams sign in on the main sign-in page.';
    default: return WRONG; // 'wrong', and anything new
  }
}

/** Phone number and PIN of a platform admin. Right: the session starts. Wrong: the words to show. */
export async function signInPlatform(phoneTyped: string, pin: string, country = ''): Promise<SignInResult> {
  const phone = normalizePhone(phoneTyped, countryOf(country).dial);
  if (!phone || !/^\d{6}$/.test(pin)) return { ok: false, message: WRONG };
  let r: Answer;
  try {
    r = await rpc<Answer>('service', 'sign_in_platform', { p_phone: phone, p_pin: pin });
  } catch (e) {
    // Never the database's text on a page anyone can open. The log gets the error alone: no PIN, number or cookie.
    console.error('Platform sign-in: sign_in_platform failed', e);
    return { ok: false, message: BROKEN };
  }
  if (!r?.ok) return { ok: false, message: refusal(r) };
  if (!r.person_id || !UUID.test(r.person_id) || !Number.isInteger(r.session_version)) {
    console.error('Platform sign-in: sign_in_platform answered ok without a person id and session version');
    return { ok: false, message: BROKEN };
  }
  const value = `platform:${r.person_id.toLowerCase()}:${r.session_version}:${nowSeconds()}`;
  (await cookies()).set(PLATFORM_COOKIE, await sign(value), session);
  return { ok: true, mustChangePin: false, home: '/platform' };
}

/** Signs out of the console: the cookie is overwritten empty and expired at its own path. */
export async function endPlatformSession() {
  (await cookies()).set(PLATFORM_COOKIE, '', { ...session, maxAge: 0 });
}

/**
 * The platform admin signed in to the console, or null. Null unless all of these hold: the cookie's signature, an
 * issue time within the last 8 hours (and not more than 5 minutes ahead), the person's current session version (a
 * changed PIN ends old sessions), and the database still counting them as a platform admin. Read once per request.
 */
export const currentPlatformAdmin = cache(async (): Promise<PlatformAdmin | null> => {
  const value = await unsign((await cookies()).get(PLATFORM_COOKIE)?.value);
  const m = value ? SESSION_VALUE.exec(value) : null;
  if (!m || !UUID.test(m[1]!)) return null;
  const age = nowSeconds() - Number(m[3]);
  if (age > MAX_AGE_SECONDS || age < -CLOCK_SKEW_SECONDS) return null;
  const id = m[1]!.toLowerCase();
  const [person] = await select<{ display_name: string; session_version: number }>('service', `people?select=display_name,session_version&id=eq.${id}`);
  if (!person || person.session_version !== Number(m[2])) return null;
  // A plain read of platform_admins with the server's key, the only key that can see it. Not rpc('is_platform_admin'):
  // a database call with that key also queues an alerts send (afterWrite) after every console view.
  const [admin] = await select<{ person_id: string }>('service', `platform_admins?select=person_id&person_id=eq.${id}`);
  if (!admin) return null;
  return { id, name: person.display_name };
});

/** The console's gate: the signed-in platform admin, or off to /platform/login. Call it before anything else. */
export async function requirePlatformAdmin(): Promise<PlatformAdmin> {
  const admin = await currentPlatformAdmin();
  if (!admin) redirect('/platform/login');
  return admin;
}
