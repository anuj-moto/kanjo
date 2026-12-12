import { countryOf, normalizePhone, parseRupees, phoneProblem } from '@kanjo/core';

// What the platform console asks for when it sets up or changes a business, checked here so a mistake gets a plain
// answer before anything is sent. The database checks the same rules again; these never relax them. Pure functions and
// data only.

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };
/** A refusal in the console's answer shape (also used by ./businesses). */
export const no = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** Typed text with the spaces tidied: trimmed, runs of spaces and line breaks made one space. */
export const tidy = (v: unknown) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');

/** India's states and union territories with their GST state codes (a GSTIN's first two digits), A to Z. */
export const STATES: readonly { code: string; name: string }[] = (
  [
    ['35', 'Andaman and Nicobar Islands'],
    ['37', 'Andhra Pradesh'],
    ['12', 'Arunachal Pradesh'],
    ['18', 'Assam'],
    ['10', 'Bihar'],
    ['04', 'Chandigarh'],
    ['22', 'Chhattisgarh'],
    ['26', 'Dadra and Nagar Haveli and Daman and Diu'],
    ['07', 'Delhi'],
    ['30', 'Goa'],
    ['24', 'Gujarat'],
    ['06', 'Haryana'],
    ['02', 'Himachal Pradesh'],
    ['01', 'Jammu and Kashmir'],
    ['20', 'Jharkhand'],
    ['29', 'Karnataka'],
    ['32', 'Kerala'],
    ['38', 'Ladakh'],
    ['31', 'Lakshadweep'],
    ['23', 'Madhya Pradesh'],
    ['27', 'Maharashtra'],
    ['14', 'Manipur'],
    ['17', 'Meghalaya'],
    ['15', 'Mizoram'],
    ['13', 'Nagaland'],
    ['21', 'Odisha'],
    ['34', 'Puducherry'],
    ['03', 'Punjab'],
    ['08', 'Rajasthan'],
    ['11', 'Sikkim'],
    ['33', 'Tamil Nadu'],
    ['36', 'Telangana'],
    ['16', 'Tripura'],
    ['09', 'Uttar Pradesh'],
    ['05', 'Uttarakhand'],
    ['19', 'West Bengal'],
  ] as const
).map(([code, name]) => ({ code, name }));

/** GST on restaurant service: 5% for most restaurants; 18% in a hotel that charges more than ₹7,500 a night for a room. */
export const GST_RATES = [
  { bp: 500, label: '5%', note: 'Most restaurants, without input tax credit' },
  { bp: 1800, label: '18%', note: 'In a hotel with rooms above ₹7,500 a night' },
] as const;

/** A made-up GSTIN in the right shape, with a check character that adds up, for placeholders and messages. */
export const SAMPLE_GSTIN = '29ABCDE1234F1ZW';
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The 15th character of a GSTIN, worked out from the first 14 (GSTN's check: weights 1 and 2 in turn, base 36). */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = BASE36.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return BASE36[(36 - (sum % 36)) % 36]!;
}

/** What is wrong with a GSTIN (already upper case, no spaces), or null when it is fine. Blank is fine: it is optional. */
export function gstinProblem(gstin: string, state: string | null): string | null {
  if (!gstin) return null;
  if (!GSTIN.test(gstin)) return `A GSTIN is 15 letters and digits, like ${SAMPLE_GSTIN}.`;
  const registered = STATES.find((s) => s.code === gstin.slice(0, 2));
  if (!registered)
    return `A GSTIN starts with its state’s code, and ${gstin.slice(0, 2)} isn’t one. Check the first two digits.`;
  if (gstinCheckCharacter(gstin) !== gstin[14])
    return 'That GSTIN doesn’t add up. Check each character against the registration.';
  if (state && registered.name !== state)
    return `That GSTIN is registered in ${registered.name}, not ${state}. Check the GSTIN or the state.`;
  return null;
}

/**
 * The settings page asks for both of these: a blank one is refused, on the field and by the server, so clearing it
 * never reads as "none" while the old value stays.
 */
export const REQUIRED_NUMBER = {
  serviceCharge: 'Give a service charge (0 for none).',
  discountLimit: 'Give a discount limit (₹0 means every discount needs the owner).',
} as const;

/** The settings as the console's form sends them. The new-business form leaves out the last three. */
export interface SettingsForm {
  name: string;
  legalName: string;
  gstin: string;
  state: string;
  gstRate: string;
  address?: string;
  serviceCharge?: string;
  discountLimit?: string;
}

/**
 * The settings in the database's shape: `p_settings` of create_business and update_business_settings, and the name.
 * Only the keys present change. A text key that is null is cleared; a number is never null: a number left blank is
 * left out, so the business keeps the one it has (create_business: the column's default).
 */
export interface Settings {
  name: string;
  legal_name: string | null;
  gstin: string | null;
  state: string;
  address?: string | null;
  gst_rate_bp?: number;
  service_charge_bp?: number;
  discount_limit_kobo?: number;
}

/** The typed settings, checked and in the database's shape, or the first thing wrong with them. */
export function readSettings(f: SettingsForm): Checked<Settings> {
  const name = tidy(f.name);
  if (name.length < 2 || name.length > 80) return no('Give the business a name of 2 to 80 characters.');
  const legal = tidy(f.legalName);
  if (legal.length > 120) return no('Keep the legal name to 120 characters.');
  const state = STATES.find((s) => s.name === f.state)?.name;
  if (!state) return no('Pick the state the business is registered in.');
  const gstin = f.gstin.replace(/\s+/g, '').toUpperCase();
  const wrong = gstinProblem(gstin, state);
  if (wrong) return no(wrong);
  const value: Settings = { name, legal_name: legal || null, gstin: gstin || null, state };

  if (f.address !== undefined) {
    const address = tidy(f.address);
    if (address.length > 200) return no('Keep the address to 200 characters.');
    value.address = address || null;
  }
  const rate = f.gstRate.trim();
  if (rate) {
    const known = GST_RATES.find((r) => String(r.bp) === rate);
    if (!known) return no('Pick the GST rate: 5% or 18%.');
    value.gst_rate_bp = known.bp;
  }
  const charge = (f.serviceCharge ?? '').trim().replace(/%$/, '').trim();
  if (charge) {
    const bp = /^\d{1,2}(\.\d{1,2})?$/.test(charge) ? Math.round(Number(charge) * 100) : -1;
    if (bp < 0 || bp > 2000) return no('The service charge is a percentage from 0 to 20, like 5 or 7.5.');
    value.service_charge_bp = bp;
  }
  const limit = (f.discountLimit ?? '').trim();
  if (limit) {
    try {
      value.discount_limit_kobo = parseRupees(limit);
    } catch {
      return no('Give the discount limit in rupees, like 1,000.');
    }
  }
  return { ok: true, value };
}

/** An outlet's name: 2 to 60 characters, as the database asks. */
export function readOutletName(v: string): Checked<string> {
  const name = tidy(v);
  return name.length >= 2 && name.length <= 60
    ? { ok: true, value: name }
    : no('Give the outlet a name of 2 to 60 characters.');
}

/** The owner's name and phone number (stored as +91…), or what is wrong with them. */
export function readOwner(name: string, phone: string, country: string): Checked<{ name: string; phone: string }> {
  const n = tidy(name);
  if (n.length < 2 || n.length > 80) return no('Give the owner’s name.');
  const e164 = normalizePhone(phone, countryOf(country).dial);
  if (!e164) return no('That phone number can’t be read. Check it and try again.');
  const problem = phoneProblem(e164, 'mobile'); // the owner signs in with it: the same rule as the sign-in form
  if (problem) return no(problem);
  return { ok: true, value: { name: n, phone: e164 } };
}

/** Why a business is being suspended: a few words at least, kept with the business and in its record. */
export function readReason(v: string, required: boolean): Checked<string | null> {
  const reason = tidy(v);
  if (reason.length > 300) return no('Keep the reason to 300 characters.');
  if (!reason) return required ? no('Say why the business is being suspended.') : { ok: true, value: null };
  return reason.length >= 3 ? { ok: true, value: reason } : no('Say a little more about why.');
}

/** "+91 98765 43210": an Indian number in the 5-5 groups people read; anything else as stored. */
export function phoneText(e164: string | null | undefined): string {
  if (!e164) return '';
  return /^\+91\d{10}$/.test(e164) ? `+91 ${e164.slice(3, 8)} ${e164.slice(8)}` : e164;
}
