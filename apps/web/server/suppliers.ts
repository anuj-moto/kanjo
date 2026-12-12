import { countryOf, readPhone } from '@kanjo/core';
import { DbError, rpc, select } from './db';

// The supplier list: the owner adds a supplier and it's live at once; the GM proposes one and it waits for the owner.

export interface SupplierRow {
  id: string;
  name: string;
  active: boolean;
  phone: string | null;
  contact_name: string | null;
  supplies: string | null;
  payment_terms_days: number | null;
  approval: 'approved' | 'pending' | 'rejected';
  requested_by: string | null;
  requested_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
}
type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

export const supplierDirectory = (personId: string, outletId: string) =>
  select<SupplierRow>(
    { personId },
    `suppliers?select=id,name,active,phone,contact_name,supplies,payment_terms_days,approval,requested_by,requested_at,decided_by,decision_note&outlet_id=eq.${outletId}&order=name`,
  );

export interface SupplierInput {
  name: string;
  phone: string;
  country?: string;
  contact: string;
  supplies: string;
  terms: string;
}
export type SupplierResult = { ok: true; approval?: 'approved' | 'pending' } | { ok: false; message: string };

function terms(t: string): number | null | string {
  if (!t.trim()) return null;
  const n = Number(t.trim());
  return Number.isInteger(n) && n >= 0 && n <= 120 ? n : 'Payment terms are a number of days, from 0 to 120.';
}
/** The WhatsApp number as stored (+91…, a mobile), or what to fix. Empty stays empty. */
const phoneOf = (input: SupplierInput): { phone: string | null } | { message: string } => {
  if (!input.phone.trim()) return { phone: null };
  const r = readPhone(input.phone, countryOf(input.country).dial, 'mobile');
  return r.ok ? { phone: r.phone } : { message: r.message };
};

export async function addSupplier(who: Who, input: SupplierInput): Promise<SupplierResult> {
  const t = terms(input.terms);
  if (typeof t === 'string') return { ok: false, message: t };
  const read = phoneOf(input);
  if ('message' in read) return { ok: false, message: read.message };
  const phone = read.phone;
  try {
    const r = await rpc<{ approval: 'approved' | 'pending' }>('service', 'add_supplier', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_name: input.name,
      p_phone: phone,
      p_contact: input.contact,
      p_supplies: input.supplies,
      p_terms: t,
    });
    return { ok: true, approval: r.approval };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function updateSupplier(who: Who, id: string, input: SupplierInput): Promise<SupplierResult> {
  const t = terms(input.terms);
  if (typeof t === 'string') return { ok: false, message: t };
  const read = phoneOf(input);
  if ('message' in read) return { ok: false, message: read.message };
  const phone = read.phone;
  try {
    await rpc('service', 'update_supplier', {
      p_supplier: id,
      p_by: who.personId,
      p_phone: phone,
      p_contact: input.contact,
      p_supplies: input.supplies,
      p_terms: t,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function decideSupplier(who: Who, id: string, approve: boolean, note: string): Promise<SupplierResult> {
  try {
    await rpc('service', 'decide_supplier', {
      p_supplier: id,
      p_by: who.personId,
      p_approve: approve,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export interface AliasRow {
  id: number;
  supplier_id: string;
  alias: string;
}
export const supplierAliases = (personId: string, outletId: string) =>
  select<AliasRow>({ personId }, `supplier_aliases?select=id,supplier_id,alias&outlet_id=eq.${outletId}&order=alias`);
const act = (work: Promise<unknown>) =>
  work.then(
    (): SupplierResult => ({ ok: true }),
    (e): SupplierResult => ({ ok: false, message: message(e) }),
  );
export const addAlias = (who: Who, supplierId: string, alias: string) =>
  act(rpc('service', 'add_alias', { p_supplier: supplierId, p_by: who.personId, p_alias: alias }));
export const removeAlias = (who: Who, aliasId: number) =>
  act(rpc('service', 'remove_alias', { p_alias: aliasId, p_by: who.personId }));
export const setSupplierActive = (who: Who, supplierId: string, active: boolean) =>
  act(rpc('service', 'set_supplier_active', { p_supplier: supplierId, p_by: who.personId, p_active: active }));
