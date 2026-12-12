import { type Kobo, advance, applyAdvance, parseRupees, payment } from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { PHOTO_TYPES, putEvidence } from './storage';

// Supplier payments. The owner pays; the GM and the accountant see them. Due dates come from the supplier's terms unless
// The owner or the GM sets one; reminders start the day before and last until the bill is paid.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
/** The database's till check: cash out beyond what the cash counter should hold needs a note saying where the cash came from. */
export const tillShort = (e: unknown) =>
  e instanceof DbError && /^the cash counter should (hold only|be empty)/.test(e.message);
const failed = (e: unknown): ActResult => ({
  ok: false,
  message: message(e),
  ...(tillShort(e) ? { till: true as const } : {}),
});

export interface Due {
  document_id: number;
  supplier_id: string;
  invoice_no: string | null;
  business_date: string;
  amount_kobo: number;
  paid_kobo: number;
  due_date: string | null;
  due_set_by: string | null;
  created_by: string;
}
export type DueRow = Due & { supplierName: string; outstanding: number };

/** Every credit bill in the books, with what it still owes and when it's due, as this person may see them. */
export async function dues(personId: string, outletId: string): Promise<DueRow[]> {
  const [rows, sups] = await Promise.all([
    select<Due>(
      { personId },
      `bill_dues?select=document_id,supplier_id,invoice_no,business_date,amount_kobo,paid_kobo,due_date,due_set_by,created_by&outlet_id=eq.${outletId}&order=due_date.asc.nullslast,business_date`,
    ),
    select<{ id: string; name: string }>({ personId }, `suppliers?select=id,name&outlet_id=eq.${outletId}`),
  ]);
  return rows.map((r) => ({
    ...r,
    supplierName: sups.find((s) => s.id === r.supplier_id)?.name ?? 'Supplier',
    outstanding: r.amount_kobo - r.paid_kobo,
  }));
}

export interface PaymentRow {
  id: number;
  supplier_id: string;
  invoice_no: string | null;
  method: 'bank' | 'cash' | null;
  amount_kobo: number;
  business_date: string;
  created_by: string;
  submitted_at: string;
  entry_id: number | null;
  advance: boolean;
}
export async function paymentHistory(personId: string, outletId: string) {
  const rows = await select<PaymentRow>(
    { personId },
    `documents?select=id,supplier_id,invoice_no,method,amount_kobo,business_date,created_by,submitted_at,entry_id,advance&outlet_id=eq.${outletId}&doc_type=eq.payment&status=eq.posted&order=submitted_at.desc&limit=50`,
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id).join(',');
  const [allocs, proofs] = await Promise.all([
    select<{ payment_id: number; bill_id: number; amount_kobo: number }>(
      { personId },
      `payment_allocations?select=payment_id,bill_id,amount_kobo&payment_id=in.(${ids})`,
    ),
    select<{ id: number; document_id: number }>(
      { personId },
      `evidence?select=id,document_id&kind=eq.payment_proof&document_id=in.(${ids})`,
    ),
  ]);
  return rows.map((r) => ({
    ...r,
    allocations: allocs.filter((a) => a.payment_id === r.id),
    proof: proofs.find((p) => p.document_id === r.id)?.id ?? null,
  }));
}
export type PaymentWithBills = Awaited<ReturnType<typeof paymentHistory>>[number];

export type ActResult = { ok: true } | { ok: false; message: string; till?: true };

export async function setDueDate(who: Who, documentId: number, due: string, note: string): Promise<ActResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return { ok: false, message: 'Pick a due date.' };
  try {
    await rpc('service', 'set_due_date', {
      p_document: documentId,
      p_by: who.personId,
      p_due: due,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export interface PayInput {
  key: string;
  supplierId: string;
  method: string;
  reference: string;
  allocations: { documentId: number; amount: string }[];
  tillNote?: string;
}

/** Records the owner's payment against the bills they picked, with the transfer screenshot if they attached one, and posts it. */
export async function payBills(who: Who, input: PayInput, proof: File | null): Promise<ActResult> {
  if (input.method !== 'bank' && input.method !== 'cash')
    return { ok: false, message: 'Say whether it was a bank transfer or cash.' };
  if (input.reference.trim().length < 2)
    return {
      ok: false,
      message: proof
        ? 'Give the bank reference from the screenshot.'
        : 'Give the bank reference, or say how it was paid.',
    };
  const allocations: { document_id: number; amount_kobo: number }[] = [];
  for (const a of input.allocations) {
    if (!a.amount.trim()) continue;
    try {
      allocations.push({ document_id: a.documentId, amount_kobo: parseRupees(a.amount) });
    } catch {
      return { ok: false, message: `The amount "${a.amount}" is unclear. Type it like 86,500.` };
    }
  }
  if (!allocations.length) return { ok: false, message: 'Pick at least one bill to pay.' };
  const total = allocations.reduce((t, a) => t + a.amount_kobo, 0) as Kobo;
  const [supplier] = await select<{ id: string; name: string }>(
    'service',
    `suppliers?select=id,name&id=eq.${encodeURIComponent(input.supplierId)}&outlet_id=eq.${who.outletId}`,
  );
  if (!supplier) return { ok: false, message: 'Pick the supplier.' };

  let stored: { path: string; sha256: string; mime: string; bytes: number } | null = null;
  if (proof && proof.size) {
    if (!PHOTO_TYPES[proof.type])
      return { ok: false, message: 'Attach the screenshot as a photo (JPEG, PNG or WebP).' };
    try {
      const s = await putEvidence(who.outletId, await proof.arrayBuffer(), proof.type);
      stored = { ...s, mime: proof.type };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
  const e = payment({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: `pay:${input.key}`,
    supplierId: supplier.id,
    supplierName: supplier.name,
    amount: total,
    method: input.method,
    reference: input.reference.trim(),
  });
  try {
    await rpc('service', 'pay_bills', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_doc_key: `pay:${input.key}`,
      p_supplier: supplier.id,
      p_method: input.method,
      p_reference: input.reference,
      p_allocations: allocations,
      p_entry: {
        memo: e.memo,
        rule_version: e.ruleVersion,
        lines: e.lines.map((l) => ({
          account: l.account,
          debit: l.debit,
          credit: l.credit,
          ...(l.supplierId ? { supplier: l.supplierId } : {}),
        })),
      },
      p_proof: stored ? { path: stored.path, sha256: stored.sha256, mime: stored.mime, bytes: stored.bytes } : null,
      p_till_note: input.method === 'cash' ? input.tillNote?.trim() || null : null,
    });
    return { ok: true };
  } catch (err) {
    return failed(err);
  }
}

export interface AdvanceInput {
  key: string;
  supplierId: string;
  method: string;
  reference: string;
  amount: string;
  confirmed: boolean;
  tillNote?: string;
}
/** An advance: paid before any bill, so it sits on supplier advances until the owner sets it against a bill. */
export async function payAdvance(who: Who, input: AdvanceInput, proof: File | null): Promise<ActResult> {
  if (!input.confirmed) return { ok: false, message: 'Switch on “This is an advance” to confirm nothing is owed yet.' };
  if (input.method !== 'bank' && input.method !== 'cash')
    return { ok: false, message: 'Say whether it was a bank transfer or cash.' };
  let amount: Kobo;
  try {
    amount = parseRupees(input.amount);
  } catch {
    return { ok: false, message: `The amount "${input.amount}" is unclear.` };
  }
  const [supplier] = await select<{ id: string; name: string }>(
    'service',
    `suppliers?select=id,name&id=eq.${encodeURIComponent(input.supplierId)}&outlet_id=eq.${who.outletId}&active=is.true`,
  );
  if (!supplier) return { ok: false, message: 'Pick the supplier.' };
  let stored: { path: string; sha256: string; mime: string; bytes: number } | null = null;
  if (proof && proof.size) {
    if (!PHOTO_TYPES[proof.type])
      return { ok: false, message: 'Attach the screenshot as a photo (JPEG, PNG or WebP).' };
    try {
      const s = await putEvidence(who.outletId, await proof.arrayBuffer(), proof.type);
      stored = { ...s, mime: proof.type };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
  const e = advance({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: `adv:${input.key}`,
    supplierId: supplier.id,
    supplierName: supplier.name,
    amount,
    reference: input.reference.trim(),
    method: input.method,
  });
  const lines = e.lines.map((l) => ({
    account: l.account,
    debit: l.debit,
    credit: l.credit,
    ...(l.supplierId ? { supplier: l.supplierId } : {}),
  }));
  try {
    await rpc('service', 'pay_advance', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_doc_key: `adv:${input.key}`,
      p_supplier: supplier.id,
      p_method: input.method,
      p_reference: input.reference,
      p_amount: amount,
      p_entry: { memo: e.memo, rule_version: e.ruleVersion, lines },
      p_proof: stored,
      p_till_note: input.method === 'cash' ? input.tillNote?.trim() || null : null,
    });
    return { ok: true };
  } catch (err) {
    return failed(err);
  }
}

/** Sets part or all of an advance against one of the same supplier's bills. */
export async function applyAdvanceToBill(
  who: Who,
  advanceId: number,
  billId: number,
  amountText: string,
): Promise<ActResult> {
  let amount: Kobo;
  try {
    amount = parseRupees(amountText);
  } catch {
    return { ok: false, message: `The amount "${amountText}" is unclear.` };
  }
  const [a] = await select<{ supplier_id: string; suppliers: { name: string } | null }>(
    'service',
    `documents?select=supplier_id,suppliers(name)&id=eq.${advanceId}&outlet_id=eq.${who.outletId}`,
  );
  const [b] = await select<{ invoice_no: string | null }>(
    'service',
    `documents?select=invoice_no&id=eq.${billId}&outlet_id=eq.${who.outletId}`,
  );
  if (!a || !b) return { ok: false, message: 'Pick the bill again.' };
  const e = applyAdvance({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: `advance:${advanceId}:bill:${billId}`,
    supplierId: a.supplier_id,
    supplierName: a.suppliers?.name ?? 'supplier',
    amount,
    ref: b.invoice_no ?? `bill ${billId}`,
  });
  try {
    await rpc('service', 'apply_advance', {
      p_advance: advanceId,
      p_bill: billId,
      p_by: who.personId,
      p_amount: amount,
      p_entry: {
        memo: e.memo,
        rule_version: e.ruleVersion,
        lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit, supplier: l.supplierId })),
      },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: message(err) };
  }
}
