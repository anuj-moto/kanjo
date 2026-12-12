import { type BillRead, type Kobo, type Outcome, checkBill, parseRupees, readingEdits } from '@kanjo/core';
import { clearValues, prefill, readerEnabled, toBillRead, type Prefill } from '@kanjo/reader';
import {
  type BillDoc,
  type LineInput,
  DOC_SELECT,
  billContext,
  confirmedValues,
  dbChecks,
  dbLines,
  entryFor,
  knownSuppliers,
  learnAlias,
  parseLines,
  readsFor,
} from './bills';
import { calendarDate } from './dates';
import { DbError, rpc, select } from './db';
import { activePolicy } from './policy';
import { receivableOrder } from './orders';
import { ensureReads } from './reader';
import { putEvidence } from './storage';

// Receiving a bill: photos first (stored at once, read in the background), then the total typed from the paper,
// then Claude's reading is shown to fill the rest. Nothing typed in the browser is trusted for the total: it is read
// back from the database, where it was recorded before the reading was revealed.

export type { LineInput };
export type Who = { personId: string; outletId: string };
export type PhotoKind = 'bill_photo' | 'goods_photo';

export type PhotoResult = { ok: true; documentId: number; evidenceId: number } | { ok: false; message: string };
export type RevealResult =
  | { kind: 'invalid'; message: string }
  | { kind: 'revealed'; reader: 'on'; prefill: Prefill }
  | { kind: 'revealed'; reader: 'off' | 'failed'; message?: string };

interface Summary {
  supplierName: string;
  total: number;
  mode: 'credit' | 'cash';
}
export type ReceiveResult =
  | { kind: 'invalid'; message: string }
  | ({ kind: 'checked'; outcome: Outcome } & Summary) // stopped and not saved: fix, retake, or ask
  | ({ kind: 'posted'; outcome: Outcome; entryId: number; businessDate: string } & Summary)
  | ({ kind: 'exception'; outcome: Outcome; assignedRole: 'gm' | 'owner' } & Summary);

export interface SubmitInput {
  documentId: number;
  supplierId: string;
  invoiceNo: string;
  noInvoiceNo: boolean;
  billDate: string;
  mode: string;
  lines: LineInput[];
  orderId?: number | null; // the delivery came against this approved order, expected today
  sendToReviewer?: boolean; // the typed total and the reading differ: let the GM look at the paper
  duplicateOverride?: boolean; // "it's a different bill": ask the owner to let a repeated invoice number through
}

const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

async function loadDraft(who: Who, documentId: number): Promise<BillDoc | string> {
  const [doc] = await select<BillDoc>('service', `documents?select=${DOC_SELECT}&id=eq.${documentId}`);
  if (!doc || doc.created_by !== who.personId || doc.outlet_id !== who.outletId)
    return 'This bill isn’t yours to send.';
  if (doc.status !== 'draft') return 'This bill was already sent. Start a new one.';
  return doc;
}

export async function addPhoto(who: Who, docKey: string, kind: PhotoKind, file: File): Promise<PhotoResult> {
  try {
    const stored = await putEvidence(who.outletId, await file.arrayBuffer(), file.type);
    const r = await rpc<{ document_id: number; evidence_id: number }>('service', 'record_evidence', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_doc_key: docKey,
      p_kind: kind,
      p_path: stored.path,
      p_sha256: stored.sha256,
      p_mime: file.type,
      p_bytes: stored.bytes,
    });
    return { ok: true, documentId: r.document_id, evidenceId: r.evidence_id };
  } catch (e) {
    return { ok: false, message: e instanceof DbError ? message(e) : (e as Error).message };
  }
}

/** Starts both readings of a stored bill photo. Called after the upload has answered, so it never holds the phone up. */
export const startReads = (evidenceId: number) => ensureReads(evidenceId).catch(() => {});

export async function reveal(who: Who, documentId: number, typedTotal: string): Promise<RevealResult> {
  const doc = await loadDraft(who, documentId);
  if (typeof doc === 'string') return { kind: 'invalid', message: doc };
  let total: Kobo;
  try {
    total = parseRupees(typedTotal);
  } catch {
    return { kind: 'invalid', message: `The total "${typedTotal}" is unclear. Type it as printed, like 86,500.` };
  }
  try {
    await rpc('service', 'record_blind_total', { p_document: documentId, p_by: who.personId, p_total: total });
  } catch (e) {
    return { kind: 'invalid', message: message(e) };
  }
  if (!readerEnabled()) return { kind: 'revealed', reader: 'off' };
  const [photo] = await select<{ id: number }>(
    'service',
    `evidence?select=id&document_id=eq.${documentId}&kind=eq.bill_photo&order=id.desc&limit=1`,
  );
  if (!photo) return { kind: 'revealed', reader: 'failed', message: 'Take the bill photo first.' };
  await ensureReads(photo.id);
  const reads = await readsFor(documentId);
  if (!reads)
    return {
      kind: 'revealed',
      reader: 'failed',
      message: 'Claude couldn’t read this bill. Fill it in from the paper.',
    };
  const p = prefill(reads[0], reads[1], await knownSuppliers(who.outletId), calendarDate());
  if (!p)
    return {
      kind: 'revealed',
      reader: 'failed',
      message: 'This photo doesn’t look like a bill. Fill it in from the paper, or retake it.',
    };
  return { kind: 'revealed', reader: 'on', prefill: p };
}

export async function submit(who: Who, input: SubmitInput): Promise<ReceiveResult> {
  const doc = await loadDraft(who, input.documentId);
  if (typeof doc === 'string') return { kind: 'invalid', message: doc };
  if (doc.blind_total_kobo === null) return { kind: 'invalid', message: 'Type the total from the paper first.' };
  const typedTotal = doc.blind_total_kobo as Kobo;

  // A delivery against an order takes the order's supplier; the bill is then checked against the order's total.
  const order = input.orderId ? await receivableOrder(who, input.orderId) : null;
  if (input.orderId && !order)
    return {
      kind: 'invalid',
      message: 'That order isn’t expected today any more. Go back and pick again, or receive it without an order.',
    };
  const supplierId = order?.supplier_id ?? input.supplierId;
  const [supplier] = await select<{ id: string; name: string }>(
    { personId: who.personId },
    `suppliers?select=id,name&id=eq.${encodeURIComponent(supplierId)}&outlet_id=eq.${who.outletId}&active=is.true`,
  );
  if (!supplier) return { kind: 'invalid', message: 'Pick the supplier from the list.' };
  const mode = input.mode === 'credit' || input.mode === 'cash' ? input.mode : null;
  if (!mode) return { kind: 'invalid', message: 'Say whether the bill was paid in cash or is on credit.' };
  const lines = parseLines(input.lines);
  if (typeof lines === 'string') return { kind: 'invalid', message: lines };
  const invoiceNo = input.noInvoiceNo ? null : input.invoiceNo.trim().toUpperCase() || null;

  const photos = await select<{ kind: string }>('service', `evidence?select=kind&document_id=eq.${doc.id}`);
  const reads = readerEnabled() ? await readsFor(doc.id) : null;
  const reader: 'on' | 'off' | 'failed' = reads ? 'on' : readerEnabled() ? 'failed' : 'off';
  const today = calendarDate();

  // With a reading, Claude's two transcriptions are the reads and anything changed away from what both clearly
  // agreed on is named. Without one, what the person typed stands in for both, exactly as before the reader existed.
  let billReads: [BillRead, BillRead];
  let edits: string[] = [];
  let printed: string | null = null;
  if (reads) {
    billReads = [toBillRead(reads[0]), toBillRead(reads[1])];
    const p = prefill(reads[0], reads[1], await knownSuppliers(who.outletId), today);
    if (p) {
      printed = p.supplier.value || null;
      edits = readingEdits(
        clearValues(p),
        confirmedValues({ supplierId: supplier.id, invoiceNo, billDate: input.billDate, lines }),
      );
    }
  } else {
    const manual: BillRead = { status: 'read', total: typedTotal, lines };
    billReads = [manual, manual];
  }

  const ctx = await billContext({
    outletId: who.outletId,
    supplierId: supplier.id,
    supplierName: supplier.name,
    invoiceNo,
    total: typedTotal,
    lines,
    excludeDocId: doc.id,
    orderId: order?.order_id ?? null,
  });
  const outcome = checkBill(
    {
      supplierId: supplier.id,
      invoiceNo,
      noInvoiceNoPrinted: input.noInvoiceNo,
      billDate: input.billDate || null,
      mode,
      hasBillPhoto: photos.some((p) => p.kind === 'bill_photo'),
      hasGoodsPhoto: photos.some((p) => p.kind === 'goods_photo'),
      typedTotal,
      reads: billReads,
      lines,
      edits,
    },
    ctx,
    await activePolicy(who.outletId),
  );
  const summary: Summary = { supplierName: supplier.name, total: typedTotal, mode };

  const reviewable =
    outcome.flags.some((f) => f === 'typed_differs' || f === 'reads_disagree' || f === 'unreadable') &&
    !outcome.flags.includes('missing');
  if (outcome.verdict === 'question' && !(input.sendToReviewer && reviewable))
    return { kind: 'checked', outcome, ...summary };
  if (outcome.verdict === 'blocked' && !input.duplicateOverride) return { kind: 'checked', outcome, ...summary };

  try {
    const r = await rpc<{ status: 'posted' | 'exception'; entry_id?: number; assigned_role?: 'gm' | 'owner' }>(
      'service',
      'submit_bill',
      {
        p_document: doc.id,
        p_by: who.personId,
        p_bill: {
          supplier_id: supplier.id,
          printed_supplier: printed,
          invoice_no: invoiceNo ?? '',
          no_invoice_no: input.noInvoiceNo,
          bill_date: input.billDate,
          mode,
          amount_kobo: typedTotal,
          reader,
          order_id: order?.order_id ?? '',
        },
        p_lines: dbLines(lines, reads ? 'read' : 'typed'),
        p_checks: dbChecks(outcome),
        p_verdict: outcome.verdict,
        p_flags: outcome.flags,
        p_policy: outcome.policyVersion,
        p_rule: outcome.ruleVersion,
        p_entry: entryFor(
          {
            id: doc.id,
            outlet_id: who.outletId,
            supplier_id: supplier.id,
            mode,
            amount: typedTotal,
            invoice_no: invoiceNo,
          },
          supplier.name,
        ),
        p_send_to_reviewer: !!input.sendToReviewer && outcome.verdict === 'question',
        p_duplicate_override: !!input.duplicateOverride && outcome.verdict === 'blocked',
      },
    );
    if (r.status === 'posted' && r.entry_id) {
      await learnAlias(who.outletId, supplier.id, printed, who.personId);
      const [entry] = await select<{ business_date: string }>(
        'service',
        `journal_entries?select=business_date&id=eq.${r.entry_id}`,
      );
      return { kind: 'posted', outcome, entryId: r.entry_id, businessDate: entry?.business_date ?? today, ...summary };
    }
    return { kind: 'exception', outcome, assignedRole: r.assigned_role ?? 'gm', ...summary };
  } catch (e) {
    return { kind: 'invalid', message: message(e) };
  }
}
