import { countryOf, splitPhone } from './countries';

/**
 * Signing in with a phone number and a PIN. A number is stored one way (+91…) whatever way it is typed, and a PIN is
 * six digits that aren't easy to guess.
 */

/**
 * A phone number as sign-in stores it (+919876543210), from whatever was typed and the country picked beside it.
 * "098765 43210" with India, "+91 98765-43210", "0091 98765 43210" and "919876543210" are all the same number:
 * a leading + or 00 means the code is already there, and the national trunk 0 is dropped.
 */
export function normalizePhone(input: string, dial = '91'): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  const code = dial.replace(/\D/g, '');
  let e164: string;
  if (raw.startsWith('+')) e164 = `+${digits}`;
  else if (raw.startsWith('00')) e164 = `+${digits.slice(2)}`;
  // Typed with the country code but no plus: long enough that the code can't be part of the national number.
  else if (code && digits.startsWith(code) && digits.length >= code.length + 9) e164 = `+${digits}`;
  else {
    const national = digits.replace(/^0+/, '');
    if (national.length < 7) return null; // too short to be anyone's number, wherever they are
    e164 = `+${code}${national}`;
  }
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** A mobile (sign-in, a supplier's WhatsApp) or any number (an outlet's phone, which may be a landline). */
export type PhoneKind = 'mobile' | 'any';

/**
 * What is wrong with a stored number for India, or null when nothing is. +91 means exactly ten digits after the code;
 * a mobile's first digit is 6, 7, 8 or 9, while a landline carries its STD code inside the ten and may start with any
 * digit. Numbers outside India are left as normalizePhone read them.
 */
export function phoneProblem(e164: string, kind: PhoneKind = 'mobile'): string | null {
  if (!e164.startsWith('+91')) return null;
  const national = e164.slice(3);
  if (national.length !== 10) return 'An Indian number has 10 digits after +91, like 98765 43210.';
  if (kind === 'mobile' && !/^[6-9]/.test(national))
    return 'An Indian mobile number starts with 6, 7, 8 or 9, like 98765 43210.';
  return null;
}

/** A typed number as it is stored (+919876543210), or what to fix: one rule for every screen that saves a phone. */
export function readPhone(
  typed: string,
  dial = '91',
  kind: PhoneKind = 'mobile',
): { ok: true; phone: string } | { ok: false; message: string } {
  const e164 = normalizePhone(typed, dial);
  if (!e164) return { ok: false, message: 'The phone number looks wrong. Check the country code and the number.' };
  const problem = phoneProblem(e164, kind);
  return problem ? { ok: false, message: problem } : { ok: true, phone: e164 };
}

/** A number as people read it: an Indian one as "+91 98765 43210", other ten-digit numbers in threes and fours. */
export function prettyPhone(phone: string, dial = '91'): string {
  const e164 = normalizePhone(phone, dial);
  if (!e164) return phone;
  const { iso, national } = splitPhone(e164);
  if (national.startsWith('+')) return e164; // a country code the picker doesn't list
  const code = countryOf(iso).dial;
  if (national.length !== 10) return `+${code} ${national}`;
  return code === '91'
    ? `+91 ${national.slice(0, 5)} ${national.slice(5)}`
    : `+${code} ${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6)}`;
}

export const PIN_LENGTH = 6;

/** Why a PIN can't be used, or null when it's fine. */
export function pinProblem(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return 'A PIN is digits only.';
  if (pin.length !== PIN_LENGTH) return `A PIN is ${PIN_LENGTH} digits.`;
  if (/^(\d)\1+$/.test(pin)) return 'Pick a PIN that isn’t one digit repeated.';
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1))
    return 'Pick a PIN that isn’t a straight run like 123456.';
  if (/^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return 'Pick a PIN that isn’t a short pattern repeated.';
  return null;
}

/** A temporary PIN for the owner to hand over: random, and never one that pinProblem() would refuse. */
export function makePin(random: (n: number) => number = (n) => Math.floor(Math.random() * n)): string {
  for (;;) {
    const pin = Array.from({ length: PIN_LENGTH }, () => random(10)).join('');
    if (!pinProblem(pin)) return pin;
  }
}
