import {
  type BillContext,
  type BillLine,
  type Kobo,
  type Outcome,
  DEFAULT_POLICY,
  invoiceKey,
  itemKey,
  parseRupees,
  purchase,
  toQtyMilli,
} from '@kanjo/core';
import { BILL_PROMPTS, type BillFields } from '@kanjo/reader';
import { calendarDate } from './dates';
import { insert, rpc, select } from './db';
import { orderCheck } from './orders';

// What receiving and fixing a bill share: parsing what was typed, the context the checks need, and the entry it posts.

export interface LineInput {
  item: string;
  qty: string;
  unitPrice: string;
  amount: string;
}
export interface BillDoc {
  id: number;
  outlet_id: string;
  status: string;
  created_by: string;
  supplier_id: string | null;
  printed_supplier: string | null;
  invoice_no: string | null;
  no_invoice_no: boolean;
  bill_date: string | null;
  mode: 'credit' | 'cash' | null;
  blind_total_kobo: number | null;
  amount_kobo: number | null;
  business_date: string | null;
  reader: string;
  revision: number;
  order_id: number | null;
}
export const DOC_SELECT =
  'id,outlet_id,status,created_by,supplier_id,printed_supplier,invoice_no,no_invoice_no,bill_date,mode,blind_total_kobo,amount_kobo,business_date,reader,revision,order_id';

const enc = encodeURIComponent;

export function parseLines(rows: LineInput[]): BillLine[] | string {
  const out: BillLine[] = [];
  for (const [i, r] of rows.entries()) {
    if (![r.item, r.qty, r.unitPrice, r.amount].some((x) => x.trim())) continue;
    const n = i + 1;
    if (!r.item.trim()) return `Line ${n}: say what the item is.`;
    const qty = Number(r.qty);
    if (!/^\d+(\.\d{1,3})?$/.test(r.qty.trim()) || qty <= 0)
      return `Line ${n}: the quantity "${r.qty}" is unclear. Use a number like 12 or 4.5.`;
    try {
      out.push({ item: r.item.trim(), qty, unitPrice: parseRupees(r.unitPrice), amount: parseRupees(r.amount) });
    } catch (e) {
      return `Line ${n}: ${(e as Error).message}. Type it as printed, like 86,500.`;
    }
  }
  return out;
}

/** The two readings of a bill's latest bill photo, if Claude has read it with the current prompts. */
export async function readsFor(documentId: number): Promise<[BillFields, BillFields] | null> {
  const [photo] = await select<{ id: number }>(
    'service',
    `evidence?select=id&document_id=eq.${documentId}&kind=eq.bill_photo&order=id.desc&limit=1`,
  );
  if (!photo) return null;
  const versions = [BILL_PROMPTS[1].version, BILL_PROMPTS[2].version].map((v) => `"${v}"`).join(',');
  const rows = await select<{ read_no: number; fields: BillFields }>(
    'service',
    `extractions?select=read_no,fields&evidence_id=eq.${photo.id}&task=eq.bill_read&outcome=eq.ok&prompt_version=in.(${enc(versions)})`,
  );
  const r1 = rows.find((r) => r.read_no === 1)?.fields,
    r2 = rows.find((r) => r.read_no === 2)?.fields;
  return r1 && r2 ? [r1, r2] : null;
}

/** Supplier names and the printed variants seen before, for matching a reading to the supplier list. */
export async function knownSuppliers(outletId: string): Promise<{ supplierId: string; name: string }[]> {
  const [sups, aliases] = await Promise.all([
    select<{ id: string; name: string }>('service', `suppliers?select=id,name&outlet_id=eq.${outletId}&active=is.true`),
    select<{ supplier_id: string; alias: string }>(
      'service',
      `supplier_aliases?select=supplier_id,alias&outlet_id=eq.${outletId}`,
    ),
  ]);
  return [
    ...sups.map((s) => ({ supplierId: s.id, name: s.name })),
    ...aliases.map((a) => ({ supplierId: a.supplier_id, name: a.alias })),
  ];
}

/** A printed name becomes a known alias only once a bill with it posts. */
export async function learnAlias(outletId: string, supplierId: string, printed: string | null, by: string) {
  if (!printed?.trim()) return;
  await insert(
    'service',
    'supplier_aliases',
    { outlet_id: outletId, supplier_id: supplierId, alias: printed.trim(), created_by: by },
    'outlet_id,alias_key',
  ).catch(() => {
    /* learning a name is a convenience; the bill has already posted */
  });
}

/**
 * Everything the checks compare a bill against: the order it came with (or none), the last approved price of each item
 * from this supplier, the invoices already in the books (as documents, and as the older journal entries), and the same
 * amount within the duplicate window.
 */
export async function billContext(o: {
  outletId: string;
  supplierId: string;
  supplierName: string;
  invoiceNo: string | null;
  total: Kobo | null;
  lines: BillLine[];
  excludeDocId: number;
  orderId: number | null;
}): Promise<BillContext> {
  const [order, prices, sameInvoice, recent, till] = await Promise.all([
    orderCheck(o.orderId),
    select<{ item_key: string; unit_price_kobo: number }>(
      'service',
      `last_unit_prices?select=item_key,unit_price_kobo&outlet_id=eq.${o.outletId}&supplier_id=eq.${o.supplierId}`,
    ),
    o.invoiceNo
      ? select<{ id: number }>(
          'service',
          `documents?select=id&doc_type=eq.bill&supplier_id=eq.${o.supplierId}&invoice_no=eq.${enc(o.invoiceNo)}&status=in.(posted,exception)&id=neq.${o.excludeDocId}`,
        )
      : Promise.resolve([]),
    o.total !== null
      ? select<{ id: number }>(
          'service',
          `documents?select=id&doc_type=eq.bill&supplier_id=eq.${o.supplierId}&amount_kobo=eq.${o.total}&status=in.(posted,exception)&id=neq.${o.excludeDocId}` +
            `&submitted_at=gte.${enc(new Date(Date.now() - DEFAULT_POLICY.duplicateWindowMinutes * 60_000).toISOString())}`,
        )
      : Promise.resolve([]),
    // What the books say is in the cash counter right now, for a bill paid in cash (after tonight's close, tomorrow's cash counter).
    rpc<number>('service', 'till_now', { p_outlet: o.outletId }).catch(() => null),
  ]);
  const priceOf = new Map(prices.map((p) => [p.item_key, p.unit_price_kobo as Kobo]));
  const lastApprovedPrice: Record<string, Kobo> = {};
  for (const l of o.lines) {
    const p = priceOf.get(itemKey(l.item));
    if (p !== undefined) lastApprovedPrice[l.item] = p;
  }

  // Bills posted before documents existed carry only a journal entry: match their key or printed reference too.
  let legacy = false;
  if (o.invoiceNo && !sameInvoice.length) {
    const memo = `Purchase bill, ${o.supplierName} ${o.invoiceNo}`;
    const [byKey, byMemo] = await Promise.all([
      select<{ id: number }>(
        'service',
        `journal_entries?select=id&idempotency_key=eq.${enc(`bill:${o.supplierId}:${o.invoiceNo}`)}`,
      ),
      select<{ id: number }>(
        'service',
        `journal_entries?select=id&outlet_id=eq.${o.outletId}&entry_type=eq.purchase&memo=ilike.${enc(memo)}`,
      ),
    ]);
    legacy = byKey.length + byMemo.length > 0;
  }
  return {
    order,
    lastApprovedPrice,
    postedInvoiceKeys: new Set(
      o.invoiceNo && (sameInvoice.length || legacy) ? [invoiceKey(o.supplierId, o.invoiceNo)] : [],
    ),
    sameAmountWithinWindow: recent.length > 0,
    today: calendarDate(),
    cashInTill: till === null ? null : (till as Kobo),
  };
}

/** The purchase entry for a bill, built by the posting rules. The database re-asserts it matches the document. */
export function entryFor(
  d: {
    id: number;
    outlet_id: string;
    supplier_id: string;
    mode: 'credit' | 'cash';
    amount: Kobo;
    invoice_no: string | null;
  },
  supplierName: string,
) {
  const e = purchase({
    outletId: d.outlet_id,
    businessDate: calendarDate(),
    idempotencyKey: `doc:${d.id}`,
    supplierId: d.supplier_id,
    supplierName,
    ref: d.invoice_no ?? '(no invoice number)',
    amount: d.amount,
    mode: d.mode,
  });
  return {
    memo: e.memo,
    rule_version: e.ruleVersion,
    lines: e.lines.map((l) => ({
      account: l.account,
      debit: l.debit,
      credit: l.credit,
      ...(l.supplierId ? { supplier: l.supplierId } : {}),
    })),
  };
}

export const dbLines = (lines: BillLine[], source: 'read' | 'typed' | 'fixed') =>
  lines.map((l) => ({
    item: l.item,
    item_key: itemKey(l.item),
    qty_milli: toQtyMilli(l.qty),
    unit_price_kobo: l.unitPrice,
    amount_kobo: l.amount,
    source,
  }));
export const dbChecks = (o: Outcome) =>
  o.checks.map((c) => ({ code: c.code, name: c.name, ok: c.ok, detail: c.detail ?? '' }));

/** The values a person confirmed, named the way readingEdits() names what Claude read clearly. */
export function confirmedValues(o: {
  supplierId: string;
  invoiceNo: string | null;
  billDate: string;
  lines: BillLine[];
}): Record<string, string> {
  const out: Record<string, string> = {
    supplier: o.supplierId,
    'invoice number': o.invoiceNo ?? '',
    'bill date': o.billDate,
  };
  o.lines.forEach((l, i) => {
    out[`line ${i + 1} item`] = l.item;
    out[`line ${i + 1} quantity`] = String(l.qty);
    out[`line ${i + 1} price`] = String(l.unitPrice);
    out[`line ${i + 1} amount`] = String(l.amount);
  });
  return out;
}
