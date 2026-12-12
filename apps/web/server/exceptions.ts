import { type BillRead, type Kobo, type Outcome, checkBill, parseRupees } from '@kanjo/core';
import { toBillRead, type BillFields } from '@kanjo/reader';
import {
  type BillDoc,
  type LineInput,
  DOC_SELECT,
  billContext,
  dbChecks,
  dbLines,
  entryFor,
  learnAlias,
  parseLines,
  readsFor,
} from './bills';
import { DbError, rpc, select } from './db';
import { activePolicy } from './policy';

// The GM's Exceptions and the owner's Approvals: bills a check stopped, read as the person so the database decides what
// they see, and cleared only through the database functions that refuse the author (the owner's own are marked).

export interface ExceptionItem {
  id: number;
  kind: string;
  reasons: string[];
  assigned_role: 'gm' | 'owner';
  status: 'open' | 'resolved' | 'rejected';
  opened_by: string;
  opened_at: string;
  escalated_at: string | null;
  self_approved: boolean;
  resolution: string | null;
  note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  documents: {
    id: number;
    supplier_id: string | null;
    printed_supplier: string | null;
    invoice_no: string | null;
    amount_kobo: number | null;
    blind_total_kobo: number | null;
    business_date: string | null;
    bill_date: string | null;
    mode: 'credit' | 'cash' | null;
    created_by: string;
    reader: string;
    revision: number;
    status: string;
    no_invoice_no: boolean;
    order_id: number | null;
  };
}
export interface DocLine {
  line_no: number;
  item: string;
  qty_milli: number;
  unit_price_kobo: number;
  amount_kobo: number;
  source: string;
}
export interface CheckRow {
  run_no: number;
  code: 'C' | 'A' | 'P' | 'D';
  name: string;
  ok: boolean;
  detail: string | null;
  verdict: string;
  run_by: string;
  at: string;
}
export interface ReadRow {
  read_no: number;
  outcome: string;
  fields: BillFields | null;
  model: string;
  prompt_version: string;
}

const X_SELECT =
  'id,kind,reasons,assigned_role,status,opened_by,opened_at,escalated_at,self_approved,resolution,note,resolved_by,resolved_at,' +
  'documents(id,supplier_id,printed_supplier,invoice_no,amount_kobo,blind_total_kobo,business_date,bill_date,mode,created_by,reader,revision,status,no_invoice_no,order_id)';

export const openExceptions = (personId: string, outletId: string) =>
  select<ExceptionItem>(
    { personId },
    `exceptions?select=${X_SELECT}&outlet_id=eq.${outletId}&status=eq.open&order=opened_at.asc`,
  );

export async function exceptionDetail(personId: string, id: number) {
  const who = { personId };
  const [x] = await select<ExceptionItem>(who, `exceptions?select=${X_SELECT}&id=eq.${id}`);
  if (!x) return null;
  const d = x.documents;
  const [lines, runs, photos] = await Promise.all([
    select<DocLine>(
      who,
      `document_lines?select=line_no,item,qty_milli,unit_price_kobo,amount_kobo,source&document_id=eq.${d.id}&revision=eq.${d.revision}&order=line_no`,
    ),
    select<CheckRow>(
      who,
      `check_runs?select=run_no,code,name,ok,detail,verdict,run_by,at&document_id=eq.${d.id}&order=run_no.desc,code`,
    ),
    select<{ id: number; kind: string }>(who, `evidence?select=id,kind&document_id=eq.${d.id}&order=id`),
  ]);
  const bill = photos.filter((p) => p.kind === 'bill_photo').at(-1);
  const reads = bill
    ? await select<ReadRow>(
        who,
        `extractions?select=read_no,outcome,fields,model,prompt_version&evidence_id=eq.${bill.id}&task=eq.bill_read&order=read_no`,
      )
    : [];
  return { x, doc: d, lines, runs, photos, reads };
}

export interface FixInput {
  supplierId: string;
  invoiceNo: string;
  noInvoiceNo: boolean;
  billDate: string;
  mode: string;
  total: string;
  lines: LineInput[];
}
export type ActResult =
  | { kind: 'invalid'; message: string }
  | { kind: 'checked'; outcome: Outcome }
  | { kind: 'done'; status: 'posted' | 'exception' | 'rejected'; assignedRole?: 'gm' | 'owner' };

const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

async function load(id: number) {
  const [x] = await select<{ id: number; status: string; document_id: number; outlet_id: string }>(
    'service',
    `exceptions?select=id,status,document_id,outlet_id&id=eq.${id}`,
  );
  if (!x || x.status !== 'open') return null;
  const [doc] = await select<BillDoc>('service', `documents?select=${DOC_SELECT}&id=eq.${x.document_id}`);
  return doc ? { x, doc } : null;
}

/** The GM or the owner corrects a stopped bill from the paper. Every check runs again; it posts only if all pass. */
export async function fixBill(by: string, outletId: string, id: number, input: FixInput): Promise<ActResult> {
  const found = await load(id);
  if (!found || found.x.outlet_id !== outletId)
    return { kind: 'invalid', message: 'This exception is already settled.' };
  const { doc } = found;
  const [supplier] = await select<{ id: string; name: string }>(
    'service',
    `suppliers?select=id,name&id=eq.${encodeURIComponent(input.supplierId)}&outlet_id=eq.${outletId}`,
  );
  if (!supplier) return { kind: 'invalid', message: 'Pick the supplier from the list.' };
  const mode = input.mode === 'credit' || input.mode === 'cash' ? input.mode : null;
  if (!mode) return { kind: 'invalid', message: 'Say whether the bill was paid in cash or is on credit.' };
  let total: Kobo;
  try {
    total = parseRupees(input.total);
  } catch {
    return { kind: 'invalid', message: `The total "${input.total}" is unclear. Type it as printed, like 86,500.` };
  }
  const lines = parseLines(input.lines);
  if (typeof lines === 'string') return { kind: 'invalid', message: lines };
  const invoiceNo = input.noInvoiceNo ? null : input.invoiceNo.trim().toUpperCase() || null;

  const reads = await readsFor(doc.id);
  const manual: BillRead = { status: 'read', total, lines };
  const ctx = await billContext({
    outletId,
    supplierId: supplier.id,
    supplierName: supplier.name,
    invoiceNo,
    total,
    lines,
    excludeDocId: doc.id,
    orderId: doc.order_id,
  });
  const outcome = checkBill(
    {
      supplierId: supplier.id,
      invoiceNo,
      noInvoiceNoPrinted: input.noInvoiceNo,
      billDate: input.billDate || null,
      mode,
      // Photos were required when the bill was sent (submit_bill refuses without them); the reviewer works from those.
      hasBillPhoto: true,
      hasGoodsPhoto: true,
      typedTotal: total,
      reads: reads ? [toBillRead(reads[0]), toBillRead(reads[1])] : [manual, manual],
      lines,
    },
    ctx,
    await activePolicy(outletId),
  );
  if (outcome.verdict === 'question' || outcome.verdict === 'blocked') return { kind: 'checked', outcome };
  try {
    const r = await rpc<{ status: 'posted' | 'exception'; assigned_role?: 'gm' | 'owner' }>('service', 'fix_bill', {
      p_document: doc.id,
      p_by: by,
      p_bill: {
        supplier_id: supplier.id,
        invoice_no: invoiceNo ?? '',
        no_invoice_no: input.noInvoiceNo,
        bill_date: input.billDate,
        mode,
        amount_kobo: total,
      },
      p_lines: dbLines(lines, 'fixed'),
      p_checks: dbChecks(outcome),
      p_verdict: outcome.verdict,
      p_flags: outcome.flags,
      p_policy: outcome.policyVersion,
      p_rule: outcome.ruleVersion,
      p_entry: entryFor(
        { id: doc.id, outlet_id: outletId, supplier_id: supplier.id, mode, amount: total, invoice_no: invoiceNo },
        supplier.name,
      ),
    });
    if (r.status === 'posted') await learnAlias(outletId, supplier.id, doc.printed_supplier, by);
    return { kind: 'done', status: r.status, ...(r.assigned_role ? { assignedRole: r.assigned_role } : {}) };
  } catch (e) {
    return { kind: 'invalid', message: message(e) };
  }
}

export type Action = 'accept' | 'approve' | 'escalate' | 'reject';

/** Mark correct (GM), approve (the owner), send to the owner, or reject. The database refuses whoever entered the bill. */
export async function resolveBill(
  by: string,
  outletId: string,
  id: number,
  action: Action,
  note: string,
): Promise<ActResult> {
  const found = await load(id);
  if (!found || found.x.outlet_id !== outletId)
    return { kind: 'invalid', message: 'This exception is already settled.' };
  const { doc } = found;
  let entry = null;
  if (action === 'accept' || action === 'approve') {
    if (!doc.supplier_id || !doc.mode || !doc.amount_kobo)
      return { kind: 'invalid', message: 'This bill is missing its supplier, total or payment. Fix it instead.' };
    const [supplier] = await select<{ name: string }>('service', `suppliers?select=name&id=eq.${doc.supplier_id}`);
    entry = entryFor(
      {
        id: doc.id,
        outlet_id: outletId,
        supplier_id: doc.supplier_id,
        mode: doc.mode,
        amount: doc.amount_kobo as Kobo,
        invoice_no: doc.invoice_no,
      },
      supplier?.name ?? '',
    );
  }
  try {
    const r = await rpc<{ status: 'posted' | 'exception' | 'rejected'; assigned_role?: 'gm' | 'owner' }>(
      'service',
      'resolve_exception',
      {
        p_exception: id,
        p_by: by,
        p_action: action,
        p_note: note,
        p_entry: entry,
      },
    );
    if (r.status === 'posted' && doc.supplier_id) await learnAlias(outletId, doc.supplier_id, doc.printed_supplier, by);
    return { kind: 'done', status: r.status, ...(r.assigned_role ? { assignedRole: r.assigned_role } : {}) };
  } catch (e) {
    return { kind: 'invalid', message: message(e) };
  }
}
