import { cache } from 'react';
import { DEFAULT_POLICY, parseRupees, type Policy } from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { UUID } from './session';

// The money limits in force: each business has its own, the latest version both an owner and the accountant of that
// business signed (policy-1.0 from the start). Every bill check uses the limits of its outlet's business and records
// their version.

/** The business an outlet belongs to, looked up once per request; null when no outlet has that id. */
const businessOf = cache(async (outletId: string): Promise<string | null> => {
  const [o] = await select<{ business_id: string }>('service', `outlets?select=business_id&id=eq.${outletId}`);
  return o?.business_id ?? null;
});

/** A business's limits in force on a day, read once per request. Before any version is signed: the defaults. */
const inForce = cache(async (businessId: string, on: string): Promise<Policy> => {
  const p = await rpc<{ version: string | null; body: Partial<Policy> | null } | null>('service', 'policy_in_force', {
    p_business: businessId,
    p_on: on,
  });
  return p?.version ? { ...DEFAULT_POLICY, ...p.body, version: p.version } : DEFAULT_POLICY;
});

/**
 * The limits in force at an outlet (those of its business), today or on the day given. Anything but an outlet's id
 * (a date, or a person's id passed by mistake) throws, rather than quietly checking against the defaults.
 */
export async function activePolicy(outletId: string, on: string = today()): Promise<Policy> {
  if (!UUID.test(outletId)) throw new Error(`activePolicy needs an outlet id, got "${outletId}"`);
  const business = await businessOf(outletId);
  if (!business) throw new Error(`activePolicy needs an outlet id: no outlet has the id "${outletId}"`);
  return inForce(business, on);
}

export interface PolicyRow {
  version: string;
  body: Partial<Policy>;
  signed_by: string[];
  effective_from: string;
  created_at: string;
  proposed_by: string | null;
  note: string | null;
}
/** Every version of the limits the person can read: row-level security keeps it to their own business. */
export const listPolicies = (personId: string) =>
  select<PolicyRow>(
    { personId },
    'policies?select=version,body,signed_by,effective_from,created_at,proposed_by,note&order=effective_from.desc,created_at.desc',
  );

type Who = { personId: string };
export type ActResult = { ok: true } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

/** The limits a person can change, in the units they think in: percentages, rupees, days. */
export const EDITABLE = [
  { key: 'unitPriceTolerancePct', label: 'Price rise the GM can clear', unit: '%' },
  { key: 'ownerApprovalPricePct', label: 'Price rise above which the owner approves', unit: '%' },
  { key: 'orderTotalTolerancePct', label: 'Bill against its order', unit: '%' },
  { key: 'noOrderLimit', label: 'Biggest bill without an order', unit: '₹' },
  { key: 'maxBillAgeDays', label: 'Oldest bill date accepted', unit: 'days' },
  { key: 'cashTolerance', label: 'Cash difference that posts without a note', unit: '₹' },
  { key: 'cashGmLimit', label: 'Cash difference the GM can explain', unit: '₹' },
  { key: 'majorAmount', label: 'Spend the GM sends on to the owner, at or above', unit: '₹' },
] as const;

export async function proposePolicy(
  who: Who,
  version: string,
  from: string,
  values: Record<string, string>,
  note: string,
): Promise<ActResult> {
  // A new version starts from the limits in force for the proposer's business, the business the database files it
  // under. Without one (no live place, or places in two businesses) it starts from the defaults, and the database refuses it.
  let current: Policy;
  try {
    const business = await rpc<string | null>('service', 'person_business', { p_person: who.personId });
    current = business ? await inForce(business, today()) : DEFAULT_POLICY;
  } catch (e) {
    return { ok: false, message: message(e) };
  }
  const body: Record<string, number> = { ...(current as unknown as Record<string, number>) };
  delete (body as Record<string, unknown>).version;
  for (const f of EDITABLE) {
    const typed = values[f.key] ?? '';
    if (f.unit === '₹') {
      // Read the way amounts are printed: "25,000", "2,50,000", "₹500", "Rs 25,000", "INR 25000". "12.5", a negative or
      // anything unclear is refused, never guessed.
      if (!typed.replace(/[,₹\s]/g, '')) continue;
      try {
        body[f.key] = parseRupees(typed);
      } catch {
        return { ok: false, message: `${f.label}: enter an amount in rupees, like 25,000.` };
      }
      continue;
    }
    const raw = typed.replace(/[,₹%\s]/g, '');
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return { ok: false, message: `${f.label}: "${typed}" is unclear.` };
    body[f.key] = n;
  }
  if (body.ownerApprovalPricePct! < body.unitPriceTolerancePct!)
    return { ok: false, message: 'The owner’s price limit can’t be below the GM’s.' };
  if (body.cashGmLimit! < body.cashTolerance!)
    return { ok: false, message: 'The GM’s cash limit can’t be below the amount that posts without a note.' };
  try {
    await rpc('service', 'propose_policy', {
      p_by: who.personId,
      p_version: version.trim(),
      p_body: body,
      p_from: from,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function signPolicy(who: Who, version: string): Promise<ActResult> {
  try {
    await rpc('service', 'sign_policy', { p_version: version, p_by: who.personId });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
