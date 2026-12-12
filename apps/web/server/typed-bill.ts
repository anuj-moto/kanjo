import { type BillRead, type Kobo, type Outcome, checkBill, parseRupees } from '@kanjo/core';
import { type LineInput, billContext, dbChecks, dbLines, parseLines } from './bills';
import { DbError, rpc, select } from './db';
import { activePolicy } from './policy';
import { receivableOrder } from './orders';
import { PHOTO_TYPES, putEvidence } from './storage';

// A bill typed in by hand, without photos: the second way in, for when the camera isn't an option. It is checked like
// any other bill, then always waits for a person (the GM, or the owner when the GM typed it or a check needs them). Photos
// can still be added while it waits.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

export interface TypedInput {
  key: string;
  supplierId: string;
  orderId: number | null;
  invoiceNo: string;
  noInvoiceNo: boolean;
  billDate: string;
  mode: string;
  lines: LineInput[];
  discount: string;
  vat: string;
  total: string;
  note: string;
}
export type TypedResult =
  | { kind: 'invalid'; message: string }
  | { kind: 'checked'; outcome: Outcome } // a duplicate: refused as it is
  | { kind: 'sent'; assignedRole: 'gm' | 'owner'; documentId: number; reasons: string[] };

const money = (v: string, what: string): Kobo | string => {
  if (!v.trim()) return 0 as Kobo;
  try {
    return parseRupees(v);
  } catch {
    return `The ${what} "${v}" is unclear. Type it as printed, like 86,500.`;
  }
};

export async function submitTyped(who: Who, input: TypedInput): Promise<TypedResult> {
  if (!/^[0-9a-f-]{36}$/.test(input.key)) return { kind: 'invalid', message: 'Start the bill again.' };
  const order = input.orderId ? await receivableOrder(who, input.orderId) : null;
  if (input.orderId && !order)
    return {
      kind: 'invalid',
      message: 'That order isn’t expected today any more. Pick again, or leave the order out.',
    };
  const supplierId = order?.supplier_id ?? input.supplierId;
  const [supplier] = await select<{ id: string; name: string }>(
    { personId: who.personId },
    `suppliers?select=id,name&id=eq.${encodeURIComponent(supplierId)}&outlet_id=eq.${who.outletId}&active=is.true`,
  );
  if (!supplier) return { kind: 'invalid', message: 'Pick the supplier from the list.' };
  const mode = input.mode === 'credit' || input.mode === 'cash' ? input.mode : null;
  if (!mode) return { kind: 'invalid', message: 'Say whether the bill was paid in cash or is on credit.' };
  if (!input.noInvoiceNo && !input.invoiceNo.trim())
    return { kind: 'invalid', message: 'Type the invoice number, or say none is printed.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.billDate))
    return { kind: 'invalid', message: 'Give the date printed on the bill.' };
  if (!input.total.trim()) return { kind: 'invalid', message: 'Type the total printed on the bill.' };
  const total = money(input.total, 'total'),
    discount = money(input.discount, 'discount'),
    vat = money(input.vat, 'GST');
  for (const v of [total, discount, vat]) if (typeof v === 'string') return { kind: 'invalid', message: v };
  const lines = parseLines(input.lines);
  if (typeof lines === 'string') return { kind: 'invalid', message: lines };
  const invoiceNo = input.noInvoiceNo ? null : input.invoiceNo.trim().toUpperCase();

  // What was typed stands in for both readings; the checks then judge it like any bill.
  const typed: BillRead = { status: 'read', total: total as Kobo, lines, discount: discount as Kobo, tax: vat as Kobo };
  const ctx = await billContext({
    outletId: who.outletId,
    supplierId: supplier.id,
    supplierName: supplier.name,
    invoiceNo,
    total: total as Kobo,
    lines,
    excludeDocId: 0,
    orderId: order?.order_id ?? null,
  });
  const outcome = checkBill(
    {
      supplierId: supplier.id,
      invoiceNo,
      noInvoiceNoPrinted: input.noInvoiceNo,
      billDate: input.billDate,
      mode,
      hasBillPhoto: true,
      hasGoodsPhoto: true,
      typedTotal: total as Kobo,
      reads: [typed, typed],
      lines,
    },
    ctx,
    await activePolicy(who.outletId),
  );
  if (outcome.verdict === 'blocked') return { kind: 'checked', outcome };
  const missing = outcome.checks.find((c) => c.code === 'C' && !c.ok);
  if (missing) return { kind: 'invalid', message: missing.detail ?? 'Something needed is missing.' };

  const reasons = [
    'Typed in by hand: no photo yet',
    ...outcome.checks.filter((c) => !c.ok).map((c) => c.detail ?? c.name),
    ...(input.note.trim() ? [`Note: ${input.note.trim()}`] : []),
  ];
  try {
    const r = await rpc<{ assigned_role: 'gm' | 'owner'; document_id: number }>('service', 'submit_typed_bill', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_doc_key: `typed:${input.key}`,
      p_bill: {
        supplier_id: supplier.id,
        invoice_no: invoiceNo ?? '',
        no_invoice_no: input.noInvoiceNo,
        bill_date: input.billDate,
        mode,
        amount_kobo: total,
        order_id: order?.order_id ?? '',
      },
      p_lines: dbLines(lines, 'typed'),
      p_checks: dbChecks(outcome),
      p_verdict: outcome.verdict,
      p_flags: outcome.flags,
      p_policy: outcome.policyVersion,
      p_rule: outcome.ruleVersion,
      p_reasons: reasons,
    });
    return { kind: 'sent', assignedRole: r.assigned_role, documentId: r.document_id, reasons };
  } catch (e) {
    return { kind: 'invalid', message: message(e) };
  }
}

/** A photo added to a bill that is waiting for review. */
export async function addPhotoLater(
  who: Who,
  documentId: number,
  kind: 'bill_photo' | 'goods_photo',
  file: File,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!PHOTO_TYPES[file.type]) return { ok: false, message: 'Send a JPEG, PNG or WebP photo.' };
  try {
    const stored = await putEvidence(who.outletId, await file.arrayBuffer(), file.type);
    await rpc('service', 'add_bill_photo', {
      p_document: documentId,
      p_by: who.personId,
      p_kind: kind,
      p_path: stored.path,
      p_sha256: stored.sha256,
      p_mime: file.type,
      p_bytes: stored.bytes,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof DbError ? message(e) : (e as Error).message };
  }
}
