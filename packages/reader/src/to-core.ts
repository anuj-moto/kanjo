import { type BillLine, type BillRead, type Kobo, matchSupplier, parseBillDate, parseRupees, sum } from '@kanjo/core';
import type { BillFields, ReadField } from './bill';

/** How sure a pre-filled value is: both readings clearly agree, one couldn't read it, it isn't printed, or they differ. */
export type Mark = 'read' | 'unclear' | 'absent' | 'disagree';
export interface Filled {
  value: string;
  mark: Mark;
  snippet: string;
}
export interface PrefillLine {
  item: Filled;
  qty: Filled;
  unitPrice: Filled;
  amount: Filled;
}
export interface Prefill {
  supplier: Filled; // the printed name
  supplierId: string | null; // matched by code to the supplier list, only when the printed name is clear
  invoiceNo: Filled;
  billDate: Filled; // value is YYYY-MM-DD once code could read the printed date
  lines: PrefillLine[];
  totals: [number | null, number | null]; // what each reading says is payable, in kobo
}

const money = (f: ReadField): Kobo | null => {
  if (f.status !== 'read') return null;
  try {
    return parseRupees(f.value);
  } catch {
    return null;
  }
};
/** The size of a printed round-off. Bills print its direction every way ("-0.40", "(0.40)", "Less: 0.40"), so only the size is taken. */
const size = (f: ReadField | undefined): Kobo | null => {
  if (!f || f.status !== 'read') return null;
  const bare = f.value
    .trim()
    .replace(/^\(\s*[-−–]\s*\)\s*/, '')
    .replace(/^[-−–+]\s*/, '')
    .replace(/^\((.*)\)$/, '$1')
    .replace(/\s*[-−–]$/, '');
  try {
    return parseRupees(bare);
  } catch {
    return null;
  }
};
const qty = (f: ReadField): number | null =>
  f.status === 'read' && /^\d+(\.\d{1,3})?$/.test(f.value.trim()) ? Number(f.value.trim()) : null;

/**
 * A reading in the engine's terms. Amounts are parsed by code; one it can't parse counts as unclear. The tax is the
 * printed total of tax when the bill has one; otherwise code adds the printed tax lines (CGST + SGST, or IGST), so
 * Claude never adds. One tax line code can't read leaves the tax unknown, never a partial sum.
 */
export function toBillRead(fields: BillFields | null): BillRead {
  if (!fields || !fields.is_a_bill) return { status: 'absent', total: null, lines: [] };
  const total = money(fields.total);
  const lines: BillLine[] = [];
  for (const l of fields.lines) {
    const q = qty(l.qty),
      p = money(l.unit_price),
      a = money(l.amount);
    if (l.item.status === 'read' && q !== null && p !== null && a !== null)
      lines.push({ item: l.item.value.trim(), qty: q, unitPrice: p, amount: a });
  }
  const extra = (f: ReadField) => money(f) ?? undefined;
  const read: BillRead = {
    status: total !== null ? 'read' : fields.total.status === 'absent' ? 'absent' : 'unclear',
    total,
    lines,
  };
  const taxLines = (fields.tax_lines ?? []).map((t) => money(t.amount)); // a reading stored before bill@2 has no tax lines
  const addedTax = taxLines.length && taxLines.every((t) => t !== null) ? sum(taxLines as Kobo[]) : undefined;
  const subtotal = extra(fields.subtotal),
    discount = extra(fields.discount),
    tax = extra(fields.tax) ?? addedTax,
    freight = extra(fields.freight);
  const roundOff = size(fields.round_off) ?? undefined;
  return {
    ...read,
    ...(subtotal !== undefined ? { subtotal } : {}),
    ...(discount !== undefined ? { discount } : {}),
    ...(tax !== undefined ? { tax } : {}),
    ...(freight !== undefined ? { freight } : {}),
    ...(roundOff ? { roundOff } : {}),
  };
}

const norm = (v: string) => v.trim().toUpperCase().replace(/\s+/g, ' ');

/** One field from two readings. Equal is decided by `same`: text for names, kobo for amounts. */
function merge(
  a: ReadField | undefined,
  b: ReadField | undefined,
  same: (x: string, y: string) => boolean = (x, y) => norm(x) === norm(y),
): Filled {
  if (!a || !b) return { value: (a ?? b)?.value.trim() ?? '', mark: 'disagree', snippet: (a ?? b)?.snippet ?? '' };
  if (a.status === 'absent' && b.status === 'absent') return { value: '', mark: 'absent', snippet: '' };
  const value = a.value.trim() || b.value.trim();
  const snippet = a.snippet || b.snippet;
  if (a.status !== 'read' || b.status !== 'read') return { value, mark: 'unclear', snippet };
  return { value, mark: same(a.value, b.value) ? 'read' : 'disagree', snippet };
}
const sameMoney = (x: string, y: string) => {
  try {
    return parseRupees(x) === parseRupees(y);
  } catch {
    return false;
  }
};

/**
 * What the screen pre-fills after the person has typed the total: the two readings merged field by field. Anything
 * not clearly agreed is marked, so the person checks it against the paper.
 */
export function prefill(
  r1: BillFields | null,
  r2: BillFields | null,
  known: readonly { supplierId: string; name: string }[],
  today: string,
): Prefill | null {
  if (!r1 || !r2 || !r1.is_a_bill || !r2.is_a_bill) return null;
  const supplier = merge(r1.supplier_name, r2.supplier_name);
  const invoiceNo = merge(r1.invoice_no, r2.invoice_no);
  const date = merge(
    r1.bill_date,
    r2.bill_date,
    (x, y) => parseBillDate(x, today) !== null && parseBillDate(x, today) === parseBillDate(y, today),
  );
  const iso = parseBillDate(date.value, today);
  const billDate: Filled = {
    value: iso ?? '',
    mark: iso ? date.mark : date.mark === 'absent' ? 'absent' : 'unclear',
    snippet: date.snippet,
  };
  const count = Math.max(r1.lines.length, r2.lines.length);
  const lines: PrefillLine[] = Array.from({ length: count }, (_, i) => {
    const a = r1.lines[i],
      b = r2.lines[i];
    return {
      item: merge(a?.item, b?.item),
      qty: merge(a?.qty, b?.qty, (x, y) => Number(x) === Number(y)),
      unitPrice: merge(a?.unit_price, b?.unit_price, sameMoney),
      amount: merge(a?.amount, b?.amount, sameMoney),
    };
  });
  return {
    supplier,
    supplierId: supplier.mark === 'read' ? matchSupplier(supplier.value, known) : null,
    invoiceNo,
    billDate,
    lines,
    totals: [money(r1.total), money(r2.total)],
  };
}

/** The values both readings clearly agreed on, named as a GM would read them. Changing one sends the bill to the GM. */
export function clearValues(p: Prefill): Record<string, string> {
  const out: Record<string, string> = {};
  if (p.supplierId && p.supplier.mark === 'read') out.supplier = p.supplierId;
  if (p.invoiceNo.mark === 'read') out['invoice number'] = p.invoiceNo.value;
  if (p.billDate.mark === 'read') out['bill date'] = p.billDate.value;
  p.lines.forEach((l, i) => {
    if (l.item.mark === 'read') out[`line ${i + 1} item`] = l.item.value;
    if (l.qty.mark === 'read') out[`line ${i + 1} quantity`] = String(Number(l.qty.value));
    if (l.unitPrice.mark === 'read')
      out[`line ${i + 1} price`] = String(money({ status: 'read', value: l.unitPrice.value, snippet: '' }));
    if (l.amount.mark === 'read')
      out[`line ${i + 1} amount`] = String(money({ status: 'read', value: l.amount.value, snippet: '' }));
  });
  return out;
}
