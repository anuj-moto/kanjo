'use server';
import { PAYMENT_METHODS, type PaymentMethod } from '@kanjo/core';
import {
  type FloorResult,
  type OrderLineInput,
  type PaymentPart,
  type Refused,
  acceptOrder,
  atOutlet,
  cancelLine,
  decideDiscount,
  decideVoid,
  declineOrder,
  floorActor,
  isManager,
  placeStaffOrder,
  reopenBill,
  requestDiscount,
  requestVoid,
  serveLines,
  takePayment,
  withdrawDiscount,
} from '@/server/floor';
import { UUID, canServe } from '@/server/session';

// The Floor's changes. Each checks the screen's gate, then that what it points at (the order, the dishes, the bill, the
// request) belongs to this outlet, then calls its database function with the signed-in person as p_by; the database
// checks everything again and its refusals come back as plain messages.

const serving = () => floorActor(canServe, 'Serving tables is not one of your duties here.');
const managing = () => floorActor(isManager, 'Only the GM or the owner decides this.');

const kobo = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const text = (s: unknown) => (typeof s === 'string' ? s.trim() : '');
const bad = (message: string): Refused => ({ ok: false, message });
const REASON = 'Say why, in 3 to 200 characters.';
const reasonOk = (r: string) => r.length >= 3 && r.length <= 200;
/** A retry key: the client makes one per order or payment, so a retry isn't sent twice. */
const keyOk = (k: unknown) => typeof k === 'string' && UUID.test(k);

export async function acceptGuestOrder(
  order: number,
  covers: number | null,
): Promise<FloorResult<{ visit_id: string }>> {
  const a = await serving();
  if ('ok' in a) return a;
  if (covers !== null && !(Number.isInteger(covers) && covers >= 1 && covers <= 99))
    return bad('Guests are a number from 1 to 99.');
  const no = await atOutlet(a, 'order', [order]);
  if (no) return no;
  return acceptOrder(a.by, order, covers);
}

export async function declineGuestOrder(order: number, reason: string): Promise<FloorResult> {
  const a = await serving();
  if ('ok' in a) return a;
  const r = text(reason);
  if (!reasonOk(r)) return bad(REASON);
  const no = await atOutlet(a, 'order', [order]);
  if (no) return no;
  return declineOrder(a.by, order, r);
}

export async function sendStaffOrder(input: {
  table: string;
  lines: OrderLineInput[];
  covers: number | null;
  note: string;
  key: string;
}): Promise<FloorResult<{ order_id: number; visit_id: string }>> {
  const a = await serving();
  if ('ok' in a) return a;
  // A server action can be called with anything: refuse what isn't an order like any other bad input.
  if (!input || typeof input !== 'object') return bad('Something went wrong. Try again.');
  if (!input.table || typeof input.table !== 'string') return bad('Choose a table first.');
  if (!keyOk(input.key)) return bad('Something went wrong. Try again.');
  if (!Array.isArray(input.lines) || !input.lines.length) return bad('Add at least one dish.');
  if (input.lines.length > 30) return bad('That is too many dishes for one order. Send it in two.');
  const lines: OrderLineInput[] = [];
  for (const l of input.lines) {
    if (!l || typeof l !== 'object' || typeof l.dish_id !== 'string') return bad('That dish isn’t on the menu.');
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20) return bad('Each dish is 1 to 20 at a time.');
    const note = text(l.note);
    if (note.length > 120) return bad('Keep each dish’s note to 120 characters.');
    lines.push({ dish_id: l.dish_id, qty: l.qty, note: note || null });
  }
  if (input.covers != null && !(Number.isInteger(input.covers) && input.covers >= 1 && input.covers <= 99))
    return bad('Guests are a number from 1 to 99.');
  const note = text(input.note);
  if (note.length > 200) return bad('Keep the order’s note to 200 characters.');
  const checks = await Promise.all([
    atOutlet(a, 'table', [input.table]),
    atOutlet(
      a,
      'dish',
      lines.map((l) => l.dish_id),
    ),
  ]);
  const no = checks.find(Boolean);
  if (no) return no;
  return placeStaffOrder(a.by, input.table, lines, input.covers ?? null, note || null, input.key);
}

export async function markServed(lines: number[]): Promise<FloorResult> {
  const a = await serving();
  if ('ok' in a) return a;
  if (!Array.isArray(lines) || !lines.length || lines.length > 200) return bad('Choose the dishes that went out.');
  const no = await atOutlet(a, 'line', lines);
  if (no) return no;
  return serveLines(a.by, [...new Set(lines)]);
}

/** Cancels up to `lines.length` units of one dish, one at a time: the database takes one line per call. */
export async function cancelDishes(lines: number[], reason: string): Promise<FloorResult<{ done: number }>> {
  const a = await serving();
  if ('ok' in a) return a;
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) return bad('Choose the dish to cancel.');
  const r = text(reason);
  if (!reasonOk(r)) return bad(REASON);
  const no = await atOutlet(a, 'line', lines);
  if (no) return no;
  return eachLine(lines, (line) => cancelLine(a.by, line, r));
}

/** Asks for a void on each unit (a manager's own request is approved at once). */
export async function voidDishes(
  lines: number[],
  reason: string,
): Promise<FloorResult<{ done: number; approved: boolean }>> {
  const a = await serving();
  if ('ok' in a) return a;
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) return bad('Choose the dish to void.');
  const r = text(reason);
  if (!reasonOk(r)) return bad(REASON);
  const no = await atOutlet(a, 'line', lines);
  if (no) return no;
  let approved = true;
  const out = await eachLine(lines, async (line) => {
    const res = await requestVoid(a.by, line, r);
    if (res.ok && res.status !== 'approved') approved = false;
    return res;
  });
  return out.ok ? { ...out, approved } : out;
}

async function eachLine(
  lines: number[],
  act: (line: number) => Promise<FloorResult>,
): Promise<FloorResult<{ done: number }>> {
  let done = 0;
  for (const line of [...new Set(lines)]) {
    const r = await act(line);
    if (!r.ok) return done ? { ok: false, message: `${done} done. ${r.message}` } : r;
    done += 1;
  }
  return { ok: true, done };
}

export async function askDiscount(
  visit: string,
  line: number | null,
  amountKobo: number,
  reason: string,
): Promise<FloorResult<{ status: string; needs_owner: boolean }>> {
  const a = await serving();
  if ('ok' in a) return a;
  if (!kobo(amountKobo) || amountKobo <= 0) return bad('Type the discount, like 100 or 49.50.');
  const r = text(reason);
  if (!reasonOk(r)) return bad(REASON);
  const checks = await Promise.all([atOutlet(a, 'visit', [visit]), line !== null ? atOutlet(a, 'line', [line]) : null]);
  const no = checks.find(Boolean);
  if (no) return no;
  return requestDiscount(a.by, visit, line, amountKobo, r);
}

export async function decideApproval(
  kind: 'void' | 'discount',
  approvalId: number,
  approve: boolean,
  note: string,
): Promise<FloorResult> {
  const a = await managing();
  if ('ok' in a) return a;
  if ((kind !== 'void' && kind !== 'discount') || typeof approve !== 'boolean')
    return bad('That request isn’t on the floor.');
  const n = text(note);
  if (n.length > 200) return bad('Keep the note to 200 characters.');
  const no = await atOutlet(a, kind, [approvalId]);
  if (no) return no;
  return kind === 'void'
    ? decideVoid(a.by, approvalId, approve, n || null)
    : decideDiscount(a.by, approvalId, approve, n || null);
}

/**
 * The person who asked for a discount withdraws it while it waits (say, one over the limit while the owner is away), so
 * the table can pay. The database checks it is theirs.
 */
export async function withdrawDiscountRequest(discountId: number): Promise<FloorResult> {
  const a = await serving();
  if ('ok' in a) return a;
  const no = await atOutlet(a, 'discount', [discountId]);
  if (no) return no;
  return withdrawDiscount(a.by, discountId);
}

export async function payBill(
  visit: string,
  rev: number,
  parts: PaymentPart[],
  key: string,
): Promise<FloorResult<{ invoice_no: string | null; total_kobo: number; change_kobo: number | null }>> {
  const a = await serving();
  if ('ok' in a) return a;
  if (!keyOk(key) || !Number.isSafeInteger(rev)) return bad('Something went wrong. Show the bill again.');
  if (!Array.isArray(parts) || parts.length > 8) return bad('Split the bill into at most 8 parts.');
  const clean: PaymentPart[] = [];
  for (const p of parts) {
    if (!(PAYMENT_METHODS as readonly PaymentMethod[]).includes(p?.method))
      return bad('Choose cash, card, or UPI or transfer for each part.');
    if (!kobo(p.amount_kobo) || p.amount_kobo <= 0) return bad('Each part needs an amount.');
    if (!kobo(p.tip_kobo)) return bad('A tip can’t be below zero.');
    if (p.tendered_kobo !== null && (!kobo(p.tendered_kobo) || p.method !== 'cash'))
      return bad('Only cash has an amount given.');
    clean.push({
      method: p.method,
      amount_kobo: p.amount_kobo,
      tip_kobo: p.tip_kobo,
      tendered_kobo: p.method === 'cash' ? p.tendered_kobo : null,
    });
  }
  const no = await atOutlet(a, 'visit', [visit]);
  if (no) return no;
  return takePayment(a.by, visit, rev, clean, key);
}

export async function reopenPaidBill(visit: string, reason: string): Promise<FloorResult> {
  const a = await managing();
  if ('ok' in a) return a;
  const r = text(reason);
  if (!reasonOk(r)) return bad(REASON);
  const no = await atOutlet(a, 'visit', [visit]);
  if (no) return no;
  return reopenBill(a.by, visit, r);
}
