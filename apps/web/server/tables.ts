import { headers as requestHeaders } from 'next/headers';
import { encode } from 'uqr';
import type { PaymentMethod } from '@kanjo/core';
import { rpc, select } from './db';
import { ping } from './live';
import { managing, refusal, reorder } from './menu';
import { UUID, canManageMenu, canSeeTableBills, type Viewer } from './session';

// A floor outlet's tables and their QR codes, kept by the owner and the GM, and its paid table bills, read by them and
// the accountant. A table's code (its token) is secret: only the server reads it, with its own key, after the gate here,
// and only for the outlet on screen. A guest who scans it lands on <app>/t/<token>; replacing it makes the printed code
// stop working at once.

export interface TableRow {
  id: string;
  label: string;
  seats: number | null;
  sort: number;
  active: boolean;
}
export type TableResult = { ok: true } | { ok: false; message: string };

export const tablesAt = (personId: string, outletId: string) =>
  select<TableRow>(
    { personId },
    `dining_tables?select=id,label,seats,sort,active&outlet_id=eq.${outletId}&order=sort,label`,
  );

/** Each table's code, by table id, for the outlet on screen: read with the server's key, only for the owner or the GM. */
export async function tableCodes(v: Viewer): Promise<Map<string, string>> {
  if (!v.outlet || !canManageMenu(v)) return new Map();
  const rows = await select<{ id: string; token: string }>(
    'service',
    `dining_tables?select=id,token&outlet_id=eq.${v.outlet.id}`,
  );
  return new Map(rows.map((r) => [r.id, r.token]));
}

/** The app's address: KANJO_APP_URL when set, else the address this request came to. */
export async function appOrigin(): Promise<string> {
  const set = process.env.KANJO_APP_URL?.trim().replace(/\/+$/, '');
  if (set) return set;
  const h = await requestHeaders();
  const host = (h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000').split(',')[0]!.trim();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = (h.get('x-forwarded-proto') ?? (local ? 'http' : 'https')).split(',')[0]!.trim();
  return `${proto}://${host}`;
}

/** What a table's QR code says: the guest page at that table. */
export const guestLink = (origin: string, token: string) => `${origin}/t/${encodeURIComponent(token)}`;

/** A QR code as squares to draw: its size in modules (with a quiet zone of 4 all round) and one SVG path of the dark ones. */
export function qrFigure(text: string): { size: number; path: string } {
  const qr = encode(text, { ecc: 'M', border: 4 });
  let path = '';
  qr.data.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let run = 1;
      while (x + run < row.length && row[x + run]) run++;
      path += `M${x} ${y}h${run}v1h-${run}z`;
      x += run - 1;
    }
  });
  return { size: qr.size, path };
}

// ---------------------------------------------------------------- changes

export interface TableInput {
  id: string | null;
  label: string;
  seats: string;
  active: boolean;
}

/** A new table goes to the end; a change keeps its place. Every field is sent as it should now be (no seats clears them). */
export async function saveTable(v: Viewer | null, input: TableInput): Promise<TableResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const seatsText = input.seats.trim();
  const seats = seatsText === '' ? null : Number(seatsText);
  if (seats !== null && (!Number.isInteger(seats) || seats < 1 || seats > 50))
    return { ok: false, message: 'Seats are a number from 1 to 50, or leave it empty.' };
  const list = await tablesAt(a.by, a.outlet.id);
  const current = input.id ? list.find((t) => t.id === input.id) : null;
  if (input.id && !current) return { ok: false, message: 'That table isn’t at this outlet.' };
  const sort = current ? current.sort : list.reduce((m, t) => Math.max(m, t.sort), 0) + 1;
  try {
    const r = await rpc<{ pings?: string[] } | null>('service', 'save_table', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_id: input.id,
      p_label: input.label,
      p_seats: seats,
      p_sort: sort,
      p_active: input.active,
    });
    ping(r?.pings ?? []);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: refusal(e) };
  }
}

export async function moveTable(v: Viewer | null, id: string, dir: -1 | 1): Promise<TableResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const list = await tablesAt(a.by, a.outlet.id);
  const table = list.find((t) => t.id === id);
  if (!table) return { ok: false, message: 'That table isn’t at this outlet.' };
  try {
    // Tables in use and switched-off ones are listed apart, so a table moves among its own kind.
    for (const { row, sort } of reorder(
      list.filter((t) => t.active === table.active),
      id,
      dir,
    )) {
      const r = await rpc<{ pings?: string[] } | null>('service', 'save_table', {
        p_outlet: a.outlet.id,
        p_by: a.by,
        p_id: row.id,
        p_label: row.label,
        p_seats: row.seats,
        p_sort: sort,
        p_active: row.active,
      });
      ping(r?.pings ?? []);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: refusal(e) };
  }
}

/** A new code for a table: the printed one stops working at once. */
export async function replaceTableCode(v: Viewer | null, tableId: string): Promise<TableResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  if (!(await tablesAt(a.by, a.outlet.id)).some((t) => t.id === tableId))
    return { ok: false, message: 'That table isn’t at this outlet.' };
  try {
    const r = await rpc<{ pings?: string[] } | null>('service', 'replace_table_token', {
      p_table: tableId,
      p_by: a.by,
    });
    ping(r?.pings ?? []);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: refusal(e) };
  }
}

// ---------------------------------------------------------------- paid table bills (read only)

export interface BillPayment {
  method: PaymentMethod;
  amount_kobo: number;
  tip_kobo: number;
  reversed_at: string | null;
}
export interface PaidBill {
  id: string;
  table_id: string;
  business_date: string;
  covers: number | null;
  paid_at: string;
  invoice_no: string | null;
  dishes_kobo: number;
  discounts_kobo: number;
  service_kobo: number;
  cgst_kobo: number;
  sgst_kobo: number;
  total_kobo: number;
  tips_kobo: number;
  reopened_count: number;
  // The rates in force when the bill was paid (take_payment keeps them); null on bills paid before they were kept.
  gst_rate_bp: number | null;
  service_charge_bp: number | null;
  dining_tables: { label: string } | null;
  bill_payments: BillPayment[];
}
const BILL_COLS =
  'id,table_id,business_date,covers,paid_at,invoice_no,dishes_kobo,discounts_kobo,service_kobo,cgst_kobo,sgst_kobo,total_kobo,tips_kobo,reopened_count,' +
  'gst_rate_bp,service_charge_bp,' +
  // Named by their foreign keys: visits and tables are also linked through the phones and orders at a table.
  'dining_tables!visits_table_id_outlet_id_fkey(label),bill_payments!bill_payments_visit_id_outlet_id_fkey(method,amount_kobo,tip_kobo,reversed_at)';

/** A day's paid bills at the outlet, in the order they were paid, as the person on screen may read them. */
export async function paidBills(v: Viewer, date: string): Promise<PaidBill[]> {
  if (!v.outlet || !canSeeTableBills(v)) return [];
  return select<PaidBill>(
    { personId: v.person.id },
    `visits?select=${BILL_COLS}&outlet_id=eq.${v.outlet.id}&business_date=eq.${date}&status=eq.paid&order=paid_at,id`,
  );
}

const DAY_MS = 86_400_000;
/** The business date `days` after `date` (before it when negative). */
const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * The days the day picker offers, newest first: the last `count` business days to `today` from the calendar (a day
 * without bills shows the screen's empty state), and the day after today when a bill is already paid on it (after
 * tonight's cash count, new tables belong to the next day). One row at most is read, so the list can't be cut short.
 */
export async function billDays(v: Viewer, today: string, count = 92): Promise<string[]> {
  const days = Array.from({ length: count }, (_, i) => shiftDate(today, -i));
  if (!v.outlet || !canSeeTableBills(v)) return days;
  const [later] = await select<{ business_date: string }>(
    { personId: v.person.id },
    `visits?select=business_date&outlet_id=eq.${v.outlet.id}&status=eq.paid&business_date=gt.${today}&order=business_date.desc&limit=1`,
  );
  return later ? [later.business_date, ...days] : days;
}

export interface InvoiceLine {
  name: string;
  price_kobo: number;
  qty: number;
}
/** Who issued the bill, as the GST invoice prints it: the business (legal name, GSTIN, address) and the outlet. */
export interface Issuer {
  business: {
    name: string;
    legal_name: string | null;
    gstin: string | null;
    address: string | null;
    state: string | null;
    gst_rate_bp: number;
    service_charge_bp: number;
  } | null;
  outlet: { name: string; address: string | null; city: string | null; tax_id: string | null } | null;
}
export interface Invoice {
  bill: PaidBill;
  lines: InvoiceLine[];
  issuer: Issuer;
}

/** One paid bill with its lines (identical dishes at the same price together), or null when it isn't a paid bill here. */
export async function invoice(v: Viewer, visitId: string): Promise<Invoice | null> {
  if (!v.outlet || !canSeeTableBills(v) || !UUID.test(visitId)) return null;
  const who = { personId: v.person.id };
  const [bill] = await select<PaidBill>(
    who,
    `visits?select=${BILL_COLS}&id=eq.${visitId}&outlet_id=eq.${v.outlet.id}&status=eq.paid`,
  );
  if (!bill) return null;
  const [rows, [business], [outlet]] = await Promise.all([
    select<{ name: string; price_kobo: number }>(
      who,
      `table_order_lines?select=name,price_kobo&visit_id=eq.${bill.id}&status=not.in.(waiting,cancelled,voided)&order=id`,
    ),
    select<NonNullable<Issuer['business']>>(
      who,
      `businesses?select=name,legal_name,gstin,address,state,gst_rate_bp,service_charge_bp&id=eq.${v.outlet.businessId}`,
    ),
    select<NonNullable<Issuer['outlet']>>(who, `outlets?select=name,address,city,tax_id&id=eq.${v.outlet.id}`),
  ]);
  const lines: InvoiceLine[] = [];
  for (const r of rows) {
    const same = lines.find((l) => l.name === r.name && l.price_kobo === r.price_kobo);
    if (same) same.qty += 1;
    else lines.push({ name: r.name, price_kobo: r.price_kobo, qty: 1 });
  }
  return { bill, lines, issuer: { business: business ?? null, outlet: outlet ?? null } };
}
