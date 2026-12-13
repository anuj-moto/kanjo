import { type BillContext, type Kobo, type OrderItem, itemKey, kobo, priceOrder, toQtyMilli } from '@kanjo/core';
import {
  ORDER_PROMPT,
  ORDER_SCHEMA_VERSION,
  ReaderError,
  readOrder,
  readerEnabled,
  splitGroups,
  type SplitGroup,
} from '@kanjo/reader';
import { knownSuppliers } from './bills';
import { today as businessToday } from './dates';
import { DbError, rpc, select } from './db';

// Orders: the chef asks, the GM approves or trims (or sends one on to the owner), and an approved order is what the next
// delivery's bill is checked against. Prices come from code, from the last approved price of each item; Claude only
// sorts the chef's message into suppliers and items.

export type Who = { personId: string; outletId: string };
export type OrderStatus = 'submitted' | 'escalated' | 'approved' | 'rejected';

export interface OrderLine {
  revision: number;
  line_no: number;
  item: string;
  qty_milli: number;
  unit_price_kobo: number | null;
  amount_kobo: number | null;
}
export interface OrderRow {
  id: number;
  outlet_id: string;
  supplier_id: string;
  request_id: number | null;
  for_date: string;
  status: OrderStatus;
  revision: number;
  standing: boolean;
  standing_until: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
  escalated_by: string | null;
  escalated_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  self_approved: boolean;
  sent_by: string | null;
  sent_at: string | null;
  sent_note: string | null;
  suppliers: { name: string; phone: string | null } | null;
  order_lines: OrderLine[];
}
export interface Delivery {
  order_id: number;
  delivery_date: string;
  status: 'received' | 'didnt_come';
  document_id: number | null;
  marked_by: string;
  marked_at: string;
  note: string | null;
}

const ORDER_SELECT =
  'id,outlet_id,supplier_id,request_id,for_date,status,revision,standing,standing_until,note,created_by,created_at,' +
  'escalated_by,escalated_at,decided_by,decided_at,self_approved,sent_by,sent_at,sent_note,suppliers(name,phone),' +
  'order_lines(revision,line_no,item,qty_milli,unit_price_kobo,amount_kobo)';

const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The lines of an order's current revision, in order. */
export const currentLines = (o: Pick<OrderRow, 'revision' | 'order_lines'>) =>
  o.order_lines.filter((l) => l.revision === o.revision).sort((a, b) => a.line_no - b.line_no);
export const orderTotal = (lines: OrderLine[]) => ({
  total: lines.reduce((s, l) => s + (l.amount_kobo ?? 0), 0),
  complete: lines.every((l) => l.amount_kobo !== null),
});
export const qtyText = (milli: number) => String(milli / 1000);

/** Whether an approved order is expected on a date, mirroring the database's expected_on. */
export const expectedOn = (o: Pick<OrderRow, 'status' | 'for_date' | 'standing' | 'standing_until'>, date: string) =>
  o.status === 'approved' &&
  (o.for_date === date ||
    (o.standing && o.for_date <= date && (o.standing_until === null || o.standing_until >= date)));

// ---------------------------------------------------------------- the chef's message

export type SplitResult =
  | { kind: 'split'; requestId: number; groups: SplitGroup[] }
  | { kind: 'off' }
  | { kind: 'failed'; requestId: number | null; message: string };

/** Claude sorts the message into suppliers and items. The message and the reading are kept, whatever the outcome. */
export async function splitOrderText(who: Who, text: string): Promise<SplitResult> {
  if (!readerEnabled()) return { kind: 'off' };
  const record = (reader: 'on' | 'failed', r?: { model: string; outcome: string; fields: unknown }) =>
    rpc<number>('service', 'record_order_request', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_text: text,
      p_reader: reader,
      p_model: r?.model ?? null,
      p_prompt: ORDER_PROMPT.version,
      p_schema: ORDER_SCHEMA_VERSION,
      p_outcome: r?.outcome ?? null,
      p_fields: r?.fields ?? null,
    });
  try {
    const r = await readOrder(text);
    const requestId = await record(r.outcome === 'ok' ? 'on' : 'failed', r);
    if (r.outcome !== 'ok')
      return { kind: 'failed', requestId, message: 'Claude couldn’t sort this message. Add the items by hand.' };
    const groups = splitGroups(r.fields, await knownSuppliers(who.outletId));
    return groups.length
      ? { kind: 'split', requestId, groups }
      : { kind: 'failed', requestId, message: 'No items were found in the message. Add them by hand.' };
  } catch (e) {
    if (!(e instanceof ReaderError)) throw e;
    const requestId = await record('failed').catch(() => null);
    return {
      kind: 'failed',
      requestId,
      message:
        e.kind === 'unavailable'
          ? 'Claude is busy right now. Add the items by hand.'
          : 'Claude couldn’t sort this message. Add the items by hand.',
    };
  }
}

// ---------------------------------------------------------------- placing orders

export interface ItemInput {
  item: string;
  qty: string;
}
export interface GroupInput {
  supplierId: string;
  items: ItemInput[];
}
export interface OrderInput {
  forDate: string;
  requestId: number | null;
  note: string;
  groups: GroupInput[];
}
export type SendResult =
  | { kind: 'invalid'; message: string }
  | {
      kind: 'sent';
      orders: { id: number; status: OrderStatus; supplierName: string; total: number; complete: boolean }[];
    };

function parseItems(rows: ItemInput[], where: string): OrderItem[] | string {
  const out: OrderItem[] = [];
  for (const [i, r] of rows.entries()) {
    if (!r.item.trim() && !r.qty.trim()) continue;
    if (!r.item.trim()) return `${where}, item ${i + 1}: say what it is.`;
    const qty = Number(r.qty.trim());
    if (!/^\d+(\.\d{1,3})?$/.test(r.qty.trim()) || qty <= 0)
      return `${where}, ${r.item.trim()}: the quantity "${r.qty}" is unclear. Use a number like 12 or 4.5.`;
    out.push({ item: r.item.trim(), qty });
  }
  return out;
}

/** Each line priced from the last approved price of the same item from this supplier; a new item has no price yet. */
export async function priceLines(outletId: string, supplierId: string, items: OrderItem[]) {
  const prices = await select<{ item_key: string; unit_price_kobo: number }>(
    'service',
    `last_unit_prices?select=item_key,unit_price_kobo&outlet_id=eq.${outletId}&supplier_id=eq.${supplierId}`,
  );
  const priced = priceOrder(items, new Map(prices.map((p) => [p.item_key, p.unit_price_kobo as Kobo])));
  return {
    ...priced,
    db: priced.lines.map((l) => ({
      item: l.item,
      item_key: itemKey(l.item),
      qty_milli: toQtyMilli(l.qty),
      unit_price_kobo: l.unitPrice,
      amount_kobo: l.amount,
    })),
  };
}

export async function sendOrders(who: Who, input: OrderInput): Promise<SendResult> {
  const today = businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.forDate) || input.forDate < today || input.forDate > addDays(today, 7)) {
    return { kind: 'invalid', message: 'Pick a delivery day from today to a week ahead.' };
  }
  const suppliers = await select<{ id: string; name: string }>(
    { personId: who.personId },
    `suppliers?select=id,name&outlet_id=eq.${who.outletId}&active=is.true`,
  );
  const name = new Map(suppliers.map((s) => [s.id, s.name]));

  // One order per supplier: two groups for the same supplier become one.
  const bySupplier = new Map<string, OrderItem[]>();
  for (const [i, g] of input.groups.entries()) {
    const where = name.get(g.supplierId) ?? `Group ${i + 1}`;
    const items = parseItems(g.items, where);
    if (typeof items === 'string') return { kind: 'invalid', message: items };
    if (!items.length) continue;
    if (!name.has(g.supplierId))
      return { kind: 'invalid', message: `Pick a supplier for ${items.map((x) => x.item).join(', ')}.` };
    bySupplier.set(g.supplierId, [...(bySupplier.get(g.supplierId) ?? []), ...items]);
  }
  if (!bySupplier.size) return { kind: 'invalid', message: 'Add at least one item.' };

  const sent: Extract<SendResult, { kind: 'sent' }>['orders'] = [];
  for (const [supplierId, items] of bySupplier) {
    const priced = await priceLines(who.outletId, supplierId, items);
    try {
      const r = await rpc<{ order_id: number; status: OrderStatus }>('service', 'submit_order', {
        p_outlet: who.outletId,
        p_by: who.personId,
        p_supplier: supplierId,
        p_for_date: input.forDate,
        p_lines: priced.db,
        p_request: input.requestId,
        p_note: input.note.trim() || null,
      });
      sent.push({
        id: r.order_id,
        status: r.status,
        supplierName: name.get(supplierId)!,
        total: priced.total,
        complete: priced.complete,
      });
    } catch (e) {
      const done = sent.length ? ` ${sent.map((s) => s.supplierName).join(', ')} went through.` : '';
      return { kind: 'invalid', message: `${name.get(supplierId)}: ${message(e)}${done}` };
    }
  }
  return { kind: 'sent', orders: sent };
}

// ---------------------------------------------------------------- reading orders, as the person

/** Orders this person may see at the outlet, newest delivery day first. Row-level security decides which. */
export const listOrders = (personId: string, outletId: string, filter = '') =>
  select<OrderRow>(
    { personId },
    `orders?select=${ORDER_SELECT}&outlet_id=eq.${outletId}${filter}&order=for_date.desc,id.desc`,
  );

export async function orderDetail(personId: string, id: number) {
  const who = { personId };
  const [o] = await select<OrderRow>(who, `orders?select=${ORDER_SELECT}&id=eq.${id}`);
  if (!o) return null;
  const [deliveries, request] = await Promise.all([
    select<Delivery>(
      who,
      `order_deliveries?select=order_id,delivery_date,status,document_id,marked_by,marked_at,note&order_id=eq.${id}&order=delivery_date.desc`,
    ),
    o.request_id
      ? select<{ text: string; reader: string }>(who, `order_requests?select=text,reader&id=eq.${o.request_id}`)
      : Promise.resolve([]),
  ]);
  return { o, deliveries, request: request[0] ?? null };
}

export interface Expected {
  order_id: number;
  supplier_id: string;
  standing: boolean;
  total_kobo: number;
  priced: boolean;
  status: 'expected' | 'received' | 'didnt_come';
  document_id: number | null;
  marked_by: string | null;
  marked_at: string | null;
  note: string | null;
}
/** The day's expected deliveries, as this person may see them, with each order's supplier and items. */
export async function expectedDeliveries(personId: string, outletId: string, date = businessToday()) {
  const rows = await rpc<Expected[]>({ personId }, 'expected_deliveries', { p_outlet: outletId, p_date: date });
  if (!rows.length) return [];
  const orders = await select<OrderRow>(
    { personId },
    `orders?select=${ORDER_SELECT}&id=in.(${rows.map((r) => r.order_id).join(',')})`,
  );
  return rows.map((r) => {
    const o = orders.find((x) => x.id === r.order_id);
    return {
      ...r,
      supplierName: o?.suppliers?.name ?? 'Supplier',
      lines: o ? currentLines(o) : [],
      sentAt: o?.sent_at ?? null,
    };
  });
}
export type ExpectedDelivery = Awaited<ReturnType<typeof expectedDeliveries>>[number];

/** What a bill received against an order is checked against: the order's total, unless an item has no price yet. */
export async function orderCheck(orderId: number | null): Promise<BillContext['order']> {
  if (!orderId) return { kind: 'none' };
  const [o] = await select<OrderRow>('service', `orders?select=${ORDER_SELECT}&id=eq.${orderId}`);
  if (!o || o.status !== 'approved') return { kind: 'none' };
  const t = orderTotal(currentLines(o));
  return { kind: o.standing ? 'standing' : 'approved', expectedTotal: t.complete ? kobo(t.total) : null };
}

// ---------------------------------------------------------------- deciding, repeating, missing

export type Decision = 'approve' | 'escalate' | 'reject';
export interface ReviewInput {
  action: Decision;
  items: ItemInput[] | null;
  standing: boolean | null;
  note: string;
}
export type ActResult = { ok: true; status: OrderStatus } | { ok: false; message: string };

export async function reviewOrder(who: Who, id: number, input: ReviewInput): Promise<ActResult> {
  const [o] = await select<OrderRow>(
    'service',
    `orders?select=${ORDER_SELECT}&id=eq.${id}&outlet_id=eq.${who.outletId}`,
  );
  if (!o) return { ok: false, message: 'No such order here.' };
  if (input.action === 'reject' && !input.note.trim())
    return { ok: false, message: 'Say why in a note, so the chef knows.' };

  // A trim is written as a new revision, priced again; unchanged lines keep the order as it was.
  let lines: unknown = null;
  if (input.items && input.action !== 'reject') {
    const items = parseItems(input.items, o.suppliers?.name ?? 'This order');
    if (typeof items === 'string') return { ok: false, message: items };
    if (!items.length) return { ok: false, message: 'Every item is gone. Reject the order instead.' };
    const was = currentLines(o)
      .map((l) => `${l.item}|${l.qty_milli}`)
      .join(';');
    const now = items.map((l) => `${l.item}|${toQtyMilli(l.qty)}`).join(';');
    if (was !== now) lines = (await priceLines(o.outlet_id, o.supplier_id, items)).db;
  }
  try {
    const r = await rpc<{ status: OrderStatus }>('service', 'review_order', {
      p_order: id,
      p_by: who.personId,
      p_action: input.action,
      p_lines: lines,
      p_standing: input.standing,
      p_note: input.note.trim() || null,
    });
    return { ok: true, status: r.status };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function setStanding(who: Who, id: number, on: boolean): Promise<ActResult> {
  try {
    await rpc('service', 'set_standing', { p_order: id, p_by: who.personId, p_on: on });
    return { ok: true, status: 'approved' };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** The order went to the supplier, who confirmed the day (or another one). Receivers and the owner are told it's coming. */
export async function markSent(who: Who, id: number, forDate: string | null, note: string): Promise<ActResult> {
  if (forDate && !/^\d{4}-\d{2}-\d{2}$/.test(forDate))
    return { ok: false, message: 'Pick the day the supplier confirmed.' };
  try {
    await rpc('service', 'mark_order_sent', {
      p_order: id,
      p_by: who.personId,
      p_for_date: forDate || null,
      p_note: note.trim() || null,
    });
    return { ok: true, status: 'approved' };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** The delivery didn't arrive today. Recorded once; the GM sees it on Today and in Orders. */
export async function markDidntCome(who: Who, orderId: number, note: string): Promise<ActResult> {
  try {
    await rpc('service', 'mark_didnt_come', {
      p_order: orderId,
      p_date: businessToday(),
      p_by: who.personId,
      p_note: note.trim() || null,
    });
    return { ok: true, status: 'approved' };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** An order a receiver may receive a bill against today: approved, expected today and not yet marked. */
export async function receivableOrder(who: Who, orderId: number) {
  const rows = await rpc<Expected[]>({ personId: who.personId }, 'expected_deliveries', {
    p_outlet: who.outletId,
    p_date: businessToday(),
  });
  return rows.find((r) => r.order_id === orderId && r.status === 'expected') ?? null;
}

/** Last approved prices per supplier, for the estimates shown while an order is typed or trimmed. */
export async function pricesBySupplier(outletId: string): Promise<Record<string, Record<string, number>>> {
  const rows = await select<{ supplier_id: string; item_key: string; unit_price_kobo: number }>(
    'service',
    `last_unit_prices?select=supplier_id,item_key,unit_price_kobo&outlet_id=eq.${outletId}`,
  );
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[r.supplier_id] ??= {})[r.item_key] = r.unit_price_kobo;
  return out;
}
