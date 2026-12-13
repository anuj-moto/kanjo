import { countryOf, readPhone } from '@kanjo/core';
import { DbError, rpc, select } from './db';

// The owner's outlets: adding another restaurant or branch, and each outlet's details (what kind of place, where it is, how
// to reach it, hours, seats, FSSAI licence number, and the name its POS prints on the day-end report, which is how an emailed
// report finds its outlet). The database checks the person is the owner and every field, and writes each change to the audit log.

export interface OutletDetails {
  id: string;
  name: string;
  kind: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  hours: string | null;
  seats: number | null;
  tax_id: string | null;
  pos_tag: string | null;
}
/** The details as a form sends them; blank means not given. */
export interface DetailsInput {
  kind: string;
  address: string;
  city: string;
  phone: string;
  country: string;
  email: string;
  hours: string;
  seats: string;
  taxId: string;
  posTag: string;
}

export type AddOutletResult = { ok: true; id: string } | { ok: false; message: string };
export type SaveResult = { ok: true } | { ok: false; message: string };

const message = (e: unknown) =>
  e instanceof DbError ? `${e.message.replace(/^[a-z]/, (c) => c.toUpperCase())}.` : 'Something went wrong. Try again.';

/**
 * The details as the database takes them, with the phone in its stored form (+91…), or what to fix. The phone may be a
 * landline: ten digits with its STD code, any first digit.
 */
function detailsJson(d: DetailsInput): { ok: true; json: Record<string, string> } | { ok: false; message: string } {
  const read = d.phone.trim() ? readPhone(d.phone, countryOf(d.country).dial, 'any') : { ok: true as const, phone: '' };
  if (!read.ok) return { ok: false, message: read.message };
  const phone = read.phone;
  // An FSSAI licence number is 14 digits (spaces as printed are dropped); empty means not given.
  const taxId = d.taxId.replace(/\s+/g, '');
  if (taxId && !/^\d{14}$/.test(taxId))
    return { ok: false, message: 'An FSSAI licence number has 14 digits. Check it on the licence, or leave it empty.' };
  return {
    ok: true,
    json: {
      kind: d.kind,
      address: d.address,
      city: d.city,
      phone,
      email: d.email,
      hours: d.hours,
      seats: d.seats,
      tax_id: taxId,
      pos_tag: d.posTag,
    },
  };
}

/** The business behind the outlets, as the person reads it (row-level security): set up by us, read-only in the app. */
export interface BusinessDetails {
  name: string;
  legal_name: string | null;
  gstin: string | null;
  state: string | null;
  gst_rate_bp: number;
}
export async function businessDetails(personId: string, businessId: string): Promise<BusinessDetails | null> {
  const [b] = await select<BusinessDetails>(
    { personId },
    `businesses?select=name,legal_name,gstin,state,gst_rate_bp&id=eq.${businessId}`,
  );
  return b ?? null;
}

export async function outletDetails(personId: string, outletId: string): Promise<OutletDetails | null> {
  const [o] = await select<OutletDetails>(
    { personId },
    `outlets?select=id,name,kind,address,city,phone,email,hours,seats,tax_id,pos_tag&id=eq.${outletId}`,
  );
  return o ?? null;
}

export async function addOutlet(by: string, name: string, details: DetailsInput): Promise<AddOutletResult> {
  const d = detailsJson(details);
  if (!d.ok) return d;
  try {
    return { ok: true, id: await rpc<string>('service', 'add_outlet', { p_by: by, p_name: name, p_details: d.json }) };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function setOutletDetails(by: string, outletId: string, details: DetailsInput): Promise<SaveResult> {
  const d = detailsJson(details);
  if (!d.ok) return d;
  try {
    await rpc('service', 'set_outlet_details', { p_by: by, p_outlet: outletId, p_details: d.json });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
