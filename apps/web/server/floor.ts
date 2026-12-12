import { notFound, redirect } from 'next/navigation';
import {
  type ApprovalStatus,
  type LineStatus,
  type OrderStatus,
  type PaymentMethod,
  type TableState,
  type TicketStatus,
  type VisitStatus,
  isLiveLine,
  tableState,
} from '@kanjo/core';
import { clock, dayOf, plainName } from '../components/kanjo/format';
import { type AlertSource, groupLines, type LineGroup } from '../components/kanjo/floor/lines';
import { personNames } from './books';
import { DbError, rpc, select } from './db';
import { ping } from './live';
import { refusal } from './menu';
import { UUID, floorOn, getViewer, has, requireViewer, type Outlet, type Viewer } from './session';

// The floor on the server: the Floor board, a table's bill and the Station screen, read as the person signed in, so
// row-level security decides what they see. What only the server may read (the floor's live channel, the bill's
// totals from bill_totals, the business's legal name, GSTIN and address for the invoice, whether the cash counter is counted)
// is read with the service key, and only after the screen's own gate for this outlet. Every change goes through a
// database function with the person as p_by; whatever channels it names are pinged so the other screens catch up.
// Server only, like everything in server/.

type Me = { personId: string };
type FloorViewer = Viewer & { outlet: Outlet };
const as = (v: Viewer): Me => ({ personId: v.person.id });

/** The GM and the owner approve voids and discounts and reopen bills. */
export const isManager = (v: Viewer) => has(v, 'owner', 'gm');

// ---------------------------------------------------------------- gates

/**
 * A floor screen calls this first. No session: sign in. An outlet that doesn't run tables has no such screen (not
 * found); someone without the duty goes back to their home screen, like every gated screen.
 */
export async function requireFloor(gate: (v: Viewer) => boolean): Promise<FloorViewer> {
  const v = await requireViewer();
  if (!floorOn(v)) notFound();
  if (!gate(v)) redirect('/');
  return v;
}

/** The same gate for a feed: 401 without a session, 404 where the outlet doesn't run tables, 403 without the duty. */
export async function feedViewer(gate: (v: Viewer) => boolean): Promise<FloorViewer | Response> {
  const v = await getViewer();
  const no = (status: number, text: string) => new Response(text, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!v) return no(401, 'Sign in first');
  if (!v.outlet || !floorOn(v)) return no(404, 'Not found');
  if (!gate(v)) return no(403, 'Not allowed');
  return v as FloorViewer;
}

// ---------------------------------------------------------------- shared reads

/**
 * The live channels of the outlet's staff screens, read with the service key (callers have checked their gate): the
 * floor's, and the menu's, so Take an order and the Station catch up as soon as a dish changes or sells out.
 */
export async function floorChannels(outletId: string): Promise<string[]> {
  const [f] = await select<{ live_key: string; menu_key: string }>(
    'service',
    `floor_settings?select=live_key,menu_key&outlet_id=eq.${outletId}`,
  );
  return f ? [`floor:${f.live_key}`, `menu:${f.menu_key}`] : [];
}

/**
 * What a feed's ETag is made of: the view, the outlet, the person, and the outlet's floor and menu revs, which every
 * change on the floor or the menu raises. Unchanged, a poll answers 304.
 */
async function revOf(v: FloorViewer, view: string): Promise<string> {
  const [f] = await select<{ rev: number; menu_rev: number }>(
    as(v),
    `floor_settings?select=rev,menu_rev&outlet_id=eq.${v.outlet.id}`,
  );
  return `${view}.${v.outlet.id}.${v.person.id}.${f?.rev ?? 0}.${f?.menu_rev ?? 0}`;
}
export const boardRev = (v: FloorViewer) => revOf(v, 'board');
export const takeRev = (v: FloorViewer) => revOf(v, 'take');
/** A table's bill's rev, or null when this person can't see that visit at this outlet. */
export async function visitRev(v: FloorViewer, id: string): Promise<string | null> {
  if (!UUID.test(id)) return null;
  const [rev, seen] = await Promise.all([
    revOf(v, `visit-${id}`),
    select<{ id: string }>(as(v), `visits?select=id&id=eq.${id}&outlet_id=eq.${v.outlet.id}`),
  ]);
  return seen.length ? rev : null;
}
export const stationRev = (v: FloorViewer) => revOf(v, 'station');

interface TableRow {
  id: string;
  label: string;
  seats: number | null;
  sort: number;
  active: boolean;
}
interface VisitRow {
  id: string;
  table_id: string;
  status: VisitStatus;
  covers: number | null;
  bill_asked_at: string | null;
  created_at: string;
}
interface OrderRow {
  id: number;
  table_id: string;
  visit_id: string | null;
  source: 'guest' | 'staff';
  status: OrderStatus;
  note: string | null;
  created_at: string;
  placed_by: string | null;
}
interface LineRow {
  id: number;
  order_id: number;
  visit_id: string | null;
  name: string;
  price_kobo: number;
  note: string | null;
  status: LineStatus;
  ticket_id: number | null;
  station_id: string | null;
  prep_minutes: number;
  ready_at: string | null;
  served_at: string | null;
  created_at: string;
}
interface VoidRow {
  id: number;
  line_id: number;
  visit_id: string;
  reason: string;
  requested_by: string;
  status: ApprovalStatus;
  decided_by: string | null;
  note: string | null;
  created_at: string;
}
interface DiscountRow {
  id: number;
  visit_id: string;
  line_id: number | null;
  amount_kobo: number;
  reason: string;
  requested_by: string;
  status: ApprovalStatus;
  needs_owner: boolean;
  decided_by: string | null;
  note: string | null;
  created_at: string;
}

// Columns are always named: some tables hide columns from signed-in people (channel keys, QR tokens, guests' IPs), and
// asking for one of those, or for *, is refused.
const TABLE_COLS = 'id,label,seats,sort,active';
const VISIT_COLS = 'id,table_id,status,covers,bill_asked_at,created_at';
const ORDER_COLS = 'id,table_id,visit_id,source,status,note,created_at,placed_by';
const LINE_COLS =
  'id,order_id,visit_id,name,price_kobo,note,status,ticket_id,station_id,prep_minutes,ready_at,served_at,created_at';
const VOID_COLS = 'id,line_id,visit_id,reason,requested_by,status,decided_by,note,created_at';
const DISCOUNT_COLS =
  'id,visit_id,line_id,amount_kobo,reason,requested_by,status,needs_owner,decided_by,note,created_at';

const inList = (xs: readonly (string | number)[]) => `(${[...new Set(xs)].join(',')})`;

/** Lines of these visits, these orders and these single lines, in one read. */
async function linesOf(
  me: Me,
  outletId: string,
  w: { visits?: string[]; orders?: number[]; ids?: number[] },
): Promise<LineRow[]> {
  const or = [
    w.visits?.length ? `visit_id.in.${inList(w.visits)}` : null,
    w.orders?.length ? `order_id.in.${inList(w.orders)}` : null,
    w.ids?.length ? `id.in.${inList(w.ids)}` : null,
  ].filter(Boolean);
  if (!or.length) return [];
  return select<LineRow>(
    me,
    `table_order_lines?select=${LINE_COLS}&outlet_id=eq.${outletId}&or=(${or.join(',')})&order=id`,
  );
}

const who = (names: Map<string, string>, me: string) => (id: string | null) =>
  id === me ? 'you' : id ? plainName(names.get(id) ?? 'someone') : 'someone';

// ---------------------------------------------------------------- the Floor board

export interface BoardTable {
  id: string;
  label: string;
  seats: number | null;
  state: TableState;
  visit: { id: string; covers: number | null; openedClock: string; opened_at: string } | null;
  /** The first order waiting at the table, if any: a table with no bill yet jumps to it. */
  firstOrder: number | null;
  waiting: number;
  ready: number;
  preparing: number;
  served: number;
}
/** A guest's order waiting for a waiter: Accept (with the number of guests when the table has no open bill) or Decline. */
export interface WaitingOrder {
  id: number;
  tableId: string;
  tableLabel: string;
  hasVisit: boolean;
  seats: number | null;
  source: 'guest' | 'staff';
  note: string | null;
  placed_at: string;
  placedClock: string;
  groups: LineGroup[];
}
export interface ReadyAtTable {
  visitId: string;
  tableLabel: string;
  ids: number[];
  groups: LineGroup[];
  since: string;
}
export interface BillAsked {
  visitId: string;
  tableLabel: string;
  at: string;
  atClock: string;
}
export interface PendingVoid {
  id: number;
  visitId: string;
  tableLabel: string;
  lineName: string;
  reason: string;
  by: string;
  atClock: string;
}
export interface PendingDiscount {
  id: number;
  visitId: string;
  tableLabel: string;
  lineName: string | null;
  amount_kobo: number;
  reason: string;
  needsOwner: boolean;
  by: string;
  atClock: string;
  /** Asked for by the person viewing: they may withdraw it. */
  mine: boolean;
}
export interface Board {
  rev: string;
  tables: BoardTable[];
  orders: WaitingOrder[];
  ready: ReadyAtTable[];
  bills: BillAsked[];
  voids: PendingVoid[];
  discounts: PendingDiscount[];
  manager: boolean;
  owner: boolean;
  readOnly: boolean;
}

/** Most urgent first: an order waiting for a waiter, the bill asked for, food ready, food on its way, served, free. */
const URGENCY: Record<TableState, number> = {
  order_waiting: 0,
  bill_asked: 1,
  ready: 2,
  preparing: 3,
  served: 4,
  free: 5,
};

export async function floorBoard(v: FloorViewer): Promise<Board> {
  const me = as(v),
    o = v.outlet.id;
  const [tables, visits, orders, voids, discounts, rev] = await Promise.all([
    select<TableRow>(me, `dining_tables?select=${TABLE_COLS}&outlet_id=eq.${o}&order=sort,label`),
    select<VisitRow>(me, `visits?select=${VISIT_COLS}&outlet_id=eq.${o}&status=eq.open`),
    select<OrderRow>(me, `table_orders?select=${ORDER_COLS}&outlet_id=eq.${o}&status=eq.waiting&order=created_at`),
    select<VoidRow>(me, `line_voids?select=${VOID_COLS}&outlet_id=eq.${o}&status=eq.requested&order=created_at`),
    select<DiscountRow>(
      me,
      `bill_discounts?select=${DISCOUNT_COLS}&outlet_id=eq.${o}&status=eq.requested&order=created_at`,
    ),
    boardRev(v),
  ]);
  const [lines, names] = await Promise.all([
    linesOf(me, o, {
      visits: visits.map((x) => x.id),
      orders: orders.map((x) => x.id),
      ids: [...voids.map((x) => x.line_id), ...discounts.flatMap((x) => (x.line_id ? [x.line_id] : []))],
    }),
    personNames([...voids.map((x) => x.requested_by), ...discounts.map((x) => x.requested_by)]),
  ]);
  const byName = who(names, v.person.id);
  const tableOf = new Map(tables.map((t) => [t.id, t]));
  const visitOf = new Map(visits.map((x) => [x.id, x]));
  const label = (tableId: string | undefined) => tableOf.get(tableId ?? '')?.label ?? '?';
  const lineOf = new Map(lines.map((l) => [l.id, l]));

  const board: BoardTable[] = tables
    .map((t, i) => {
      const visit = visits.find((x) => x.table_id === t.id) ?? null;
      const waiting = orders.filter((x) => x.table_id === t.id).length;
      const own = visit ? lines.filter((l) => l.visit_id === visit.id && isLiveLine(l.status)) : [];
      const state = tableState({
        visit: visit ? { status: visit.status, billAskedAt: visit.bill_asked_at } : null,
        waitingOrders: waiting,
        lines: own,
      });
      return {
        i,
        active: t.active,
        row: {
          id: t.id,
          label: t.label,
          seats: t.seats,
          state,
          visit: visit
            ? { id: visit.id, covers: visit.covers, openedClock: clock(visit.created_at), opened_at: visit.created_at }
            : null,
          firstOrder: orders.find((x) => x.table_id === t.id)?.id ?? null,
          waiting,
          ready: own.filter((l) => l.status === 'ready').length,
          preparing: own.filter((l) => l.status === 'new' || l.status === 'preparing').length,
          served: own.filter((l) => l.status === 'served').length,
        } satisfies BoardTable,
      };
    })
    // A table switched off still shows while it has something going on.
    .filter((t) => t.active || t.row.state !== 'free')
    .sort((a, b) => URGENCY[a.row.state] - URGENCY[b.row.state] || a.i - b.i)
    .map((t) => t.row);

  const waitingOrders: WaitingOrder[] = orders.map((x) => ({
    id: x.id,
    tableId: x.table_id,
    tableLabel: label(x.table_id),
    hasVisit: visits.some((y) => y.table_id === x.table_id),
    seats: tableOf.get(x.table_id)?.seats ?? null,
    source: x.source,
    note: x.note,
    placed_at: x.created_at,
    placedClock: clock(x.created_at),
    groups: groupLines(lines.filter((l) => l.order_id === x.id)),
  }));

  const ready: ReadyAtTable[] = visits
    .map((x) => {
      const own = lines.filter((l) => l.visit_id === x.id && l.status === 'ready');
      const since = own.map((l) => l.ready_at ?? l.created_at).sort()[0] ?? '';
      return {
        visitId: x.id,
        tableLabel: label(x.table_id),
        ids: own.map((l) => l.id),
        groups: groupLines(own),
        since,
      };
    })
    .filter((r) => r.ids.length)
    .sort((a, b) => a.since.localeCompare(b.since));

  const bills: BillAsked[] = visits
    .filter((x) => x.bill_asked_at)
    .sort((a, b) => a.bill_asked_at!.localeCompare(b.bill_asked_at!))
    .map((x) => ({
      visitId: x.id,
      tableLabel: label(x.table_id),
      at: x.bill_asked_at!,
      atClock: clock(x.bill_asked_at!),
    }));

  return {
    rev,
    tables: board,
    orders: waitingOrders,
    ready,
    bills,
    voids: voids.map((x) => ({
      id: x.id,
      visitId: x.visit_id,
      tableLabel: label(visitOf.get(x.visit_id)?.table_id),
      lineName: lineOf.get(x.line_id)?.name ?? 'A dish',
      reason: x.reason,
      by: byName(x.requested_by),
      atClock: clock(x.created_at),
    })),
    discounts: discounts.map((x) => ({
      id: x.id,
      visitId: x.visit_id,
      tableLabel: label(visitOf.get(x.visit_id)?.table_id),
      lineName: x.line_id ? (lineOf.get(x.line_id)?.name ?? 'A dish') : null,
      amount_kobo: x.amount_kobo,
      reason: x.reason,
      needsOwner: x.needs_owner,
      by: byName(x.requested_by),
      atClock: clock(x.created_at),
      mine: x.requested_by === v.person.id,
    })),
    manager: isManager(v),
    owner: has(v, 'owner'),
    readOnly: v.readOnly,
  };
}

// ---------------------------------------------------------------- taking an order

export interface TakeTable {
  id: string;
  label: string;
  seats: number | null;
  visit: { id: string; covers: number | null } | null;
  waiting: number;
}
export interface MenuDish {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  price_kobo: number;
  prep_minutes: number;
  diet: 'veg' | 'non_veg' | 'egg' | null;
  available: boolean;
}
export interface Take {
  rev: string;
  tables: TakeTable[];
  categories: { id: string; name: string }[];
  dishes: MenuDish[];
  readOnly: boolean;
  /** What the floor's alerts are made from, as on the Floor board, so a waiter taking an order still hears them. */
  alerts: AlertSource;
}

export async function takeData(v: FloorViewer): Promise<Take> {
  const me = as(v),
    o = v.outlet.id;
  const manager = isManager(v);
  const [tables, visits, orders, categories, dishes, rev, voids, discounts] = await Promise.all([
    select<TableRow>(me, `dining_tables?select=${TABLE_COLS}&outlet_id=eq.${o}&order=sort,label`),
    select<VisitRow>(me, `visits?select=${VISIT_COLS}&outlet_id=eq.${o}&status=eq.open`),
    select<{ id: number; table_id: string }>(
      me,
      `table_orders?select=id,table_id&outlet_id=eq.${o}&status=eq.waiting&order=created_at`,
    ),
    select<{ id: string; name: string }>(
      me,
      `menu_categories?select=id,name&outlet_id=eq.${o}&active=is.true&order=sort,name`,
    ),
    select<MenuDish>(
      me,
      `dishes?select=id,category_id,name,description,price_kobo,prep_minutes,diet,available&outlet_id=eq.${o}&active=is.true&order=sort,name`,
    ),
    takeRev(v),
    manager
      ? select<{ id: number; visit_id: string }>(
          me,
          `line_voids?select=id,visit_id&outlet_id=eq.${o}&status=eq.requested&order=created_at`,
        )
      : Promise.resolve([]),
    manager
      ? select<{ id: number; visit_id: string; needs_owner: boolean }>(
          me,
          `bill_discounts?select=id,visit_id,needs_owner&outlet_id=eq.${o}&status=eq.requested&order=created_at`,
        )
      : Promise.resolve([]),
  ]);
  const ready = visits.length
    ? await select<{ id: number; visit_id: string }>(
        me,
        `table_order_lines?select=id,visit_id&outlet_id=eq.${o}&visit_id=in.${inList(visits.map((x) => x.id))}&status=eq.ready&order=id`,
      )
    : [];
  const labelOf = new Map(tables.map((t) => [t.id, t.label]));
  const visitLabel = (id: string) => labelOf.get(visits.find((x) => x.id === id)?.table_id ?? '') ?? '?';
  return {
    rev,
    // A switched-off table takes no new order (it is still named in the alerts while something goes on at it).
    tables: tables
      .filter((t) => t.active)
      .map((t) => {
        const visit = visits.find((x) => x.table_id === t.id);
        return {
          id: t.id,
          label: t.label,
          seats: t.seats,
          visit: visit ? { id: visit.id, covers: visit.covers } : null,
          waiting: orders.filter((x) => x.table_id === t.id).length,
        };
      }),
    categories,
    dishes,
    readOnly: v.readOnly,
    alerts: {
      orders: orders.map((x) => ({ id: x.id, tableLabel: labelOf.get(x.table_id) ?? '?' })),
      ready: visits
        .map((x) => ({
          tableLabel: labelOf.get(x.table_id) ?? '?',
          ids: ready.filter((l) => l.visit_id === x.id).map((l) => l.id),
        }))
        .filter((r) => r.ids.length),
      bills: visits
        .filter((x) => x.bill_asked_at)
        .map((x) => ({ visitId: x.id, tableLabel: labelOf.get(x.table_id) ?? '?', at: x.bill_asked_at! })),
      voids: voids.map((x) => ({ id: x.id, tableLabel: visitLabel(x.visit_id) })),
      discounts: discounts.map((x) => ({ id: x.id, tableLabel: visitLabel(x.visit_id), needsOwner: x.needs_owner })),
      manager,
      owner: has(v, 'owner'),
    },
  };
}

// ---------------------------------------------------------------- what waits for a manager, for Today

/** A void or a discount on the floor waiting for this person's decision, as Today lists it. */
export interface FloorApproval {
  key: string;
  kind: 'void' | 'discount';
  visitId: string;
  tableLabel: string;
  what: string;
  amount_kobo: number | null;
  reason: string;
  by: string;
}

/**
 * The floor's requests waiting for this person, at an outlet that runs tables: for the owner, the discounts over the
 * business's limit (only the owner approves those); for a GM, the voids and the discounts within it. At an outlet with
 * no GM the owner gets those too, as their bell does (`floor_approvers`, asked with the server's key). Read as the person.
 */
export async function floorApprovals(v: Viewer): Promise<FloorApproval[]> {
  if (!v.outlet || !floorOn(v) || !isManager(v)) return [];
  const owner = has(v, 'owner');
  const me = as(v),
    o = v.outlet.id;
  // Everything waiting: a GM's view, or the owner's where no GM holds a place.
  const everything =
    !owner || ((await rpc<string[] | null>('service', 'floor_approvers', { p_outlet: o })) ?? []).includes('owner');
  const whose = owner ? (everything ? '' : '&needs_owner=is.true') : '&needs_owner=is.false';
  const [voids, discounts] = await Promise.all([
    everything
      ? select<VoidRow>(me, `line_voids?select=${VOID_COLS}&outlet_id=eq.${o}&status=eq.requested&order=created_at`)
      : Promise.resolve([] as VoidRow[]),
    select<DiscountRow>(
      me,
      `bill_discounts?select=${DISCOUNT_COLS}&outlet_id=eq.${o}&status=eq.requested${whose}&order=created_at`,
    ),
  ]);
  if (!voids.length && !discounts.length) return [];
  const visitIds = [...voids.map((x) => x.visit_id), ...discounts.map((x) => x.visit_id)];
  const [visits, lines, names] = await Promise.all([
    select<{ id: string; table_id: string }>(
      me,
      `visits?select=id,table_id&outlet_id=eq.${o}&id=in.${inList(visitIds)}`,
    ),
    linesOf(me, o, {
      ids: [...voids.map((x) => x.line_id), ...discounts.flatMap((x) => (x.line_id ? [x.line_id] : []))],
    }),
    personNames([...voids.map((x) => x.requested_by), ...discounts.map((x) => x.requested_by)]),
  ]);
  const tables = visits.length
    ? await select<{ id: string; label: string }>(
        me,
        `dining_tables?select=id,label&id=in.${inList(visits.map((x) => x.table_id))}`,
      )
    : [];
  const byName = who(names, v.person.id);
  const label = (visitId: string) =>
    tables.find((t) => t.id === visits.find((x) => x.id === visitId)?.table_id)?.label ?? '?';
  const dish = (lineId: number | null) => (lineId ? (lines.find((l) => l.id === lineId)?.name ?? 'A dish') : null);
  return [
    ...voids.map((x): FloorApproval => ({
      key: `void:${x.id}`,
      kind: 'void',
      visitId: x.visit_id,
      tableLabel: label(x.visit_id),
      what: dish(x.line_id) ?? 'A dish',
      amount_kobo: null,
      reason: x.reason,
      by: byName(x.requested_by),
    })),
    ...discounts.map((x): FloorApproval => ({
      key: `discount:${x.id}`,
      kind: 'discount',
      visitId: x.visit_id,
      tableLabel: label(x.visit_id),
      what: dish(x.line_id) ?? 'the whole bill',
      amount_kobo: x.amount_kobo,
      reason: x.reason,
      by: byName(x.requested_by),
    })),
  ];
}

// ---------------------------------------------------------------- a table's bill

/** The bill's figures: bill_totals while the bill is open, the visit's snapshot once paid. Nothing is added up here. */
export interface BillFigures {
  dishes_kobo: number;
  discounts_kobo: number;
  service_kobo: number;
  cgst_kobo: number;
  sgst_kobo: number;
  total_kobo: number;
  /** Total less GST, as the invoice prints it: the value GST was charged on. */
  taxable_kobo: number;
  tips_kobo: number | null;
  /**
   * The GST rate and service charge the bill is at, in basis points: the rates snapshotted when it was paid, or the
   * business's rates today while it is open (or when a bill paid before the snapshot has none).
   */
  gst_rate_bp: number;
  service_charge_bp: number;
}
/**
 * The invoice's heading: the restaurant's name, and the business's legal name, GSTIN and address; with the business's
 * rates today (an open bill is at these) and its discount limit.
 */
export interface BillHeader {
  tradeName: string;
  legalName: string;
  gstin: string | null;
  address: string | null;
  gstRateBp: number;
  serviceBp: number;
  discountLimitKobo: number;
}
export interface VisitLine extends LineRow {
  voidWaiting: boolean;
  discountWaiting: boolean;
}
export interface VisitApproval {
  id: number;
  kind: 'void' | 'discount';
  lineName: string | null;
  amount_kobo: number | null;
  reason: string;
  status: ApprovalStatus;
  needsOwner: boolean;
  by: string;
  atClock: string;
  decidedBy: string | null;
  note: string | null;
  /** Asked for by the person viewing: a discount of theirs still waiting may be withdrawn. */
  mine: boolean;
}
export interface VisitPayment {
  id: number;
  method: PaymentMethod;
  amount_kobo: number;
  tip_kobo: number;
  tendered_kobo: number | null;
  change_kobo: number | null;
  by: string;
  atClock: string;
  reversed: boolean;
  reverseReason: string | null;
}
export interface VisitDetail {
  rev: string;
  visit: {
    id: string;
    tableId: string;
    tableLabel: string;
    status: VisitStatus;
    covers: number | null;
    business_date: string;
    bill_asked_at: string | null;
    openedClock: string;
    opened_at: string;
    paidWhen: string | null;
    paidBy: string | null;
    invoice_no: string | null;
    reopened_count: number;
    /** The bill's rev when it was read: payment sends it back, and a bill changed since is refused. */
    rev: number;
  };
  lines: VisitLine[];
  waitingOrders: WaitingOrder[];
  approvals: VisitApproval[];
  payments: VisitPayment[];
  bill: BillFigures | null;
  header: BillHeader;
  canReopen: boolean;
  manager: boolean;
  owner: boolean;
  readOnly: boolean;
}

interface VisitFull extends VisitRow {
  business_date: string;
  paid_at: string | null;
  paid_by: string | null;
  invoice_no: string | null;
  reopened_count: number;
  rev: number;
  dishes_kobo: number | null;
  discounts_kobo: number | null;
  service_kobo: number | null;
  cgst_kobo: number | null;
  sgst_kobo: number | null;
  total_kobo: number | null;
  tips_kobo: number | null;
  gst_rate_bp: number | null;
  service_charge_bp: number | null;
}
interface PaymentRow {
  id: number;
  method: PaymentMethod;
  amount_kobo: number;
  tip_kobo: number;
  tendered_kobo: number | null;
  change_kobo: number | null;
  taken_by: string;
  taken_at: string;
  reversed_at: string | null;
  reverse_reason: string | null;
}
interface Totals {
  dishes_kobo: number;
  discounts_kobo: number;
  base_kobo: number;
  service_kobo: number;
  cgst_kobo: number;
  sgst_kobo: number;
  gst_kobo: number;
  total_kobo: number;
  rev: number;
}

const FULL_VISIT_COLS = `${VISIT_COLS},business_date,paid_at,paid_by,invoice_no,reopened_count,rev,dishes_kobo,discounts_kobo,service_kobo,cgst_kobo,sgst_kobo,total_kobo,tips_kobo,gst_rate_bp,service_charge_bp`;
const PAYMENT_COLS =
  'id,method,amount_kobo,tip_kobo,tendered_kobo,change_kobo,taken_by,taken_at,reversed_at,reverse_reason';

/** The restaurant's name and the business's invoice details, with the service key (the caller has checked its gate). */
async function billHeader(outlet: Outlet): Promise<BillHeader> {
  type Row = {
    name: string;
    address: string | null;
    businesses: {
      name: string;
      legal_name: string | null;
      gstin: string | null;
      address: string | null;
      gst_rate_bp: number;
      service_charge_bp: number;
      discount_limit_kobo: number;
    } | null;
  };
  const [o] = await select<Row>(
    'service',
    `outlets?select=name,address,businesses(name,legal_name,gstin,address,gst_rate_bp,service_charge_bp,discount_limit_kobo)&id=eq.${outlet.id}`,
  );
  const b = o?.businesses;
  // Every outlet belongs to a business, and a business always has its rates: no guessing a rate onto an invoice.
  if (!o || !b) throw new Error(`No business found for outlet ${outlet.id}`);
  return {
    tradeName: o.name,
    legalName: b.legal_name ?? b.name,
    gstin: b.gstin,
    address: b.address ?? o.address,
    gstRateBp: b.gst_rate_bp,
    serviceBp: b.service_charge_bp,
    discountLimitKobo: b.discount_limit_kobo,
  };
}

/** bill_totals, read with GET (a stable function), so polling it writes nothing. */
async function billTotals(visitId: string): Promise<Totals | null> {
  const [t] = await select<Totals>('service', `rpc/bill_totals?p_visit=${visitId}`);
  return t ?? null;
}

export async function visitDetail(v: FloorViewer, id: string): Promise<VisitDetail | null> {
  if (!UUID.test(id)) return null;
  const me = as(v),
    o = v.outlet.id;
  const [visit] = await select<VisitFull>(me, `visits?select=${FULL_VISIT_COLS}&id=eq.${id}&outlet_id=eq.${o}`);
  if (!visit) return null;
  const [tables, lines, waiting, voids, discounts, payments, rev, header] = await Promise.all([
    select<TableRow>(me, `dining_tables?select=${TABLE_COLS}&id=eq.${visit.table_id}`),
    select<LineRow>(me, `table_order_lines?select=${LINE_COLS}&visit_id=eq.${id}&order=id`),
    visit.status === 'open'
      ? select<OrderRow>(
          me,
          `table_orders?select=${ORDER_COLS}&table_id=eq.${visit.table_id}&status=eq.waiting&order=created_at`,
        )
      : Promise.resolve([] as OrderRow[]),
    select<VoidRow>(me, `line_voids?select=${VOID_COLS}&visit_id=eq.${id}&order=created_at`),
    select<DiscountRow>(me, `bill_discounts?select=${DISCOUNT_COLS}&visit_id=eq.${id}&order=created_at`),
    select<PaymentRow>(me, `bill_payments?select=${PAYMENT_COLS}&visit_id=eq.${id}&order=id`),
    revOf(v, `visit-${id}`),
    billHeader(v.outlet),
  ]);
  const manager = isManager(v);
  const [waitingLines, totals, counted, names] = await Promise.all([
    linesOf(me, o, { orders: waiting.map((x) => x.id) }),
    visit.status === 'open' ? billTotals(id) : Promise.resolve(null),
    visit.status === 'paid' && manager
      ? rpc<boolean>('service', 'till_counted', { p_outlet: o, p_date: visit.business_date })
      : Promise.resolve(true),
    personNames([
      visit.paid_by,
      ...voids.flatMap((x) => [x.requested_by, x.decided_by]),
      ...discounts.flatMap((x) => [x.requested_by, x.decided_by]),
      ...payments.map((p) => p.taken_by),
    ]),
  ]);
  const byName = who(names, v.person.id);
  const tableLabel = tables[0]?.label ?? '?';
  const lineName = (lineId: number | null) => (lineId ? (lines.find((l) => l.id === lineId)?.name ?? 'A dish') : null);

  const snap = visit.total_kobo !== null && visit.status === 'paid';
  // The rates the bill is at: the visit's snapshot once paid (an open bill has none), else the business's today.
  const rates = {
    gst_rate_bp: visit.gst_rate_bp ?? header.gstRateBp,
    service_charge_bp: visit.service_charge_bp ?? header.serviceBp,
  };
  const bill: BillFigures | null = totals
    ? {
        dishes_kobo: totals.dishes_kobo,
        discounts_kobo: totals.discounts_kobo,
        service_kobo: totals.service_kobo,
        cgst_kobo: totals.cgst_kobo,
        sgst_kobo: totals.sgst_kobo,
        total_kobo: totals.total_kobo,
        taxable_kobo: totals.total_kobo - totals.gst_kobo,
        tips_kobo: null,
        ...rates,
      }
    : snap
      ? {
          dishes_kobo: visit.dishes_kobo ?? 0,
          discounts_kobo: visit.discounts_kobo ?? 0,
          service_kobo: visit.service_kobo ?? 0,
          cgst_kobo: visit.cgst_kobo ?? 0,
          sgst_kobo: visit.sgst_kobo ?? 0,
          total_kobo: visit.total_kobo ?? 0,
          taxable_kobo: (visit.total_kobo ?? 0) - (visit.cgst_kobo ?? 0) - (visit.sgst_kobo ?? 0),
          tips_kobo: visit.tips_kobo,
          ...rates,
        }
      : null;

  return {
    rev,
    visit: {
      id: visit.id,
      tableId: visit.table_id,
      tableLabel,
      status: visit.status,
      covers: visit.covers,
      business_date: visit.business_date,
      bill_asked_at: visit.bill_asked_at,
      openedClock: clock(visit.created_at),
      opened_at: visit.created_at,
      paidWhen: visit.paid_at ? `${dayOf(visit.paid_at)}, ${clock(visit.paid_at)}` : null,
      paidBy: visit.paid_by ? byName(visit.paid_by) : null,
      invoice_no: visit.invoice_no,
      reopened_count: visit.reopened_count,
      rev: totals?.rev ?? visit.rev,
    },
    lines: lines.map((l) => ({
      ...l,
      voidWaiting: voids.some((x) => x.line_id === l.id && x.status === 'requested'),
      discountWaiting: discounts.some((x) => x.line_id === l.id && x.status === 'requested'),
    })),
    waitingOrders: waiting.map((x) => ({
      id: x.id,
      tableId: x.table_id,
      tableLabel,
      hasVisit: true,
      seats: tables[0]?.seats ?? null,
      source: x.source,
      note: x.note,
      placed_at: x.created_at,
      placedClock: clock(x.created_at),
      groups: groupLines(waitingLines.filter((l) => l.order_id === x.id)),
    })),
    approvals: [
      ...voids.map((x): VisitApproval => ({
        id: x.id,
        kind: 'void',
        lineName: lineName(x.line_id),
        amount_kobo: null,
        reason: x.reason,
        status: x.status,
        needsOwner: false,
        by: byName(x.requested_by),
        atClock: clock(x.created_at),
        decidedBy: x.decided_by ? byName(x.decided_by) : null,
        note: x.note,
        mine: x.requested_by === v.person.id,
      })),
      ...discounts.map((x): VisitApproval => ({
        id: x.id,
        kind: 'discount',
        lineName: lineName(x.line_id),
        amount_kobo: x.amount_kobo,
        reason: x.reason,
        status: x.status,
        needsOwner: x.needs_owner,
        by: byName(x.requested_by),
        atClock: clock(x.created_at),
        decidedBy: x.decided_by ? byName(x.decided_by) : null,
        note: x.note,
        mine: x.requested_by === v.person.id,
      })),
    ],
    payments: payments.map((p) => ({
      id: p.id,
      method: p.method,
      amount_kobo: p.amount_kobo,
      tip_kobo: p.tip_kobo,
      tendered_kobo: p.tendered_kobo,
      change_kobo: p.change_kobo,
      by: byName(p.taken_by),
      atClock: clock(p.taken_at),
      reversed: p.reversed_at !== null,
      reverseReason: p.reverse_reason,
    })),
    bill,
    header,
    canReopen: visit.status === 'paid' && manager && !counted,
    manager,
    owner: has(v, 'owner'),
    readOnly: v.readOnly,
  };
}

// ---------------------------------------------------------------- the Station screen

export interface StationTicket {
  id: number;
  stationId: string;
  status: TicketStatus;
  tableLabel: string;
  orderNote: string | null;
  accepted_at: string;
  acceptedClock: string;
  started_at: string | null;
  due_at: string | null;
  dueClock: string | null;
  ready_at: string | null;
  groups: LineGroup[];
}
export interface StationDish {
  id: string;
  name: string;
  station_id: string | null;
  available: boolean;
}
export interface StationBoard {
  rev: string;
  stations: { id: string; name: string; kind: 'kitchen' | 'bar' }[];
  tickets: StationTicket[];
  dishes: StationDish[];
  readOnly: boolean;
}

interface TicketRow {
  id: number;
  order_id: number;
  station_id: string;
  status: TicketStatus;
  created_at: string;
  started_at: string | null;
  due_at: string | null;
  ready_at: string | null;
}

export async function stationBoard(v: FloorViewer): Promise<StationBoard> {
  const me = as(v),
    o = v.outlet.id;
  const [stations, tickets, dishes, rev] = await Promise.all([
    select<{ id: string; name: string; kind: 'kitchen' | 'bar' }>(
      me,
      `stations?select=id,name,kind&outlet_id=eq.${o}&active=is.true&order=sort,name`,
    ),
    select<TicketRow>(
      me,
      `station_tickets?select=id,order_id,station_id,status,created_at,started_at,due_at,ready_at&outlet_id=eq.${o}&status=in.(new,preparing,ready)&order=created_at`,
    ),
    select<StationDish>(
      me,
      `dishes?select=id,name,station_id,available&outlet_id=eq.${o}&active=is.true&order=sort,name`,
    ),
    stationRev(v),
  ]);
  const orderIds = tickets.map((t) => t.order_id);
  const [orders, lines] = await Promise.all([
    orderIds.length
      ? select<{ id: number; table_id: string; note: string | null }>(
          me,
          `table_orders?select=id,table_id,note&id=in.${inList(orderIds)}`,
        )
      : Promise.resolve([]),
    tickets.length
      ? select<LineRow>(
          me,
          `table_order_lines?select=${LINE_COLS}&ticket_id=in.${inList(tickets.map((t) => t.id))}&status=in.(new,preparing,ready,served,voided)&order=id`,
        )
      : Promise.resolve([] as LineRow[]),
  ]);
  const tableIds = orders.map((x) => x.table_id);
  const tables = tableIds.length
    ? await select<{ id: string; label: string }>(me, `dining_tables?select=id,label&id=in.${inList(tableIds)}`)
    : [];
  const orderOf = new Map(orders.map((x) => [x.id, x]));
  const labelOf = new Map(tables.map((t) => [t.id, t.label]));
  return {
    rev,
    stations,
    tickets: tickets.map((t) => {
      const order = orderOf.get(t.order_id);
      return {
        id: t.id,
        stationId: t.station_id,
        status: t.status,
        tableLabel: labelOf.get(order?.table_id ?? '') ?? '?',
        orderNote: order?.note ?? null,
        accepted_at: t.created_at,
        acceptedClock: clock(t.created_at),
        started_at: t.started_at,
        due_at: t.due_at,
        dueClock: t.due_at ? clock(t.due_at) : null,
        ready_at: t.ready_at,
        groups: groupLines(lines.filter((l) => l.ticket_id === t.id)),
      };
    }),
    dishes,
    readOnly: v.readOnly,
  };
}

// ---------------------------------------------------------------- who may change what

export type Refused = { ok: false; message: string };
/** Someone allowed to make a change: who they are (p_by), and the outlet everything they change must belong to. */
export interface Actor {
  by: string;
  outletId: string;
  me: Me;
}

/**
 * What every Floor and Station change calls first. No session: sign in. Then refused, plainly: an outlet that doesn't
 * run tables, the owner viewing as someone else, or someone without the screen's duty.
 */
export async function floorActor(allowed: (v: Viewer) => boolean, refused: string): Promise<Actor | Refused> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (!floorOn(v)) return { ok: false, message: 'This outlet doesn’t run tables.' };
  if (v.readOnly) return { ok: false, message: 'You are viewing as someone else, so nothing can be changed.' };
  if (!allowed(v)) return { ok: false, message: refused };
  return { by: v.signedIn.id, outletId: v.outlet.id, me: { personId: v.signedIn.id } };
}

/** What a change can point at: its table, whether its id is a uuid (else a number), and the refusal when it isn't here. */
const TARGETS = {
  table: { from: 'dining_tables', uuid: true, missing: 'That table isn’t at this outlet.' },
  order: { from: 'table_orders', uuid: false, missing: 'That order isn’t on the floor.' },
  line: { from: 'table_order_lines', uuid: false, missing: 'That dish isn’t on the floor.' },
  visit: { from: 'visits', uuid: true, missing: 'That bill isn’t on the floor.' },
  ticket: { from: 'station_tickets', uuid: false, missing: 'That ticket isn’t on this station.' },
  void: { from: 'line_voids', uuid: false, missing: 'That request isn’t on the floor.' },
  discount: { from: 'bill_discounts', uuid: false, missing: 'That request isn’t on the floor.' },
  dish: { from: 'dishes', uuid: true, missing: 'That dish isn’t on the menu.' },
} as const;
export type Target = keyof typeof TARGETS;

/**
 * Confirms that every id is a row of this kind at the actor's outlet, read as the actor (so row-level security has its
 * say too) and filtered to their outlet, before any change is sent. Null when all are; a plain refusal otherwise,
 * including for an id that isn't even the right shape.
 */
export async function atOutlet(a: Actor, kind: Target, ids: readonly unknown[]): Promise<Refused | null> {
  const t = TARGETS[kind];
  const no: Refused = { ok: false, message: t.missing };
  const shaped = (x: unknown): x is string | number =>
    t.uuid ? typeof x === 'string' && UUID.test(x) : typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
  if (!ids.length || !ids.every(shaped)) return no;
  const want = [...new Set(ids as (string | number)[])];
  try {
    const found = await select<{ id: string | number }>(
      a.me,
      `${t.from}?select=id&outlet_id=eq.${a.outletId}&id=in.${inList(want)}`,
    );
    return new Set(found.map((r) => r.id)).size === want.length ? null : no;
  } catch (e) {
    console.error('Unexpected error checking a floor change:', e);
    return { ok: false, message: 'Something went wrong. Try again.' };
  }
}

// ---------------------------------------------------------------- changes

export type FloorResult<T = object> = ({ ok: true } & T) | { ok: false; message: string; stale?: boolean };

/**
 * Calls a floor function with the service key and pings what it names. The channels stay on the server: the screen gets
 * the answer without them (they include guests' phones' keys). A refusal comes back in the app's words (the database's
 * sentence, capitalised, with a full stop); anything unexpected is logged first.
 */
async function change<T extends object>(fn: string, args: Record<string, unknown>): Promise<FloorResult<T>> {
  try {
    const out = await rpc<T & { pings?: unknown }>('service', fn, args);
    const { pings: named, ...rest } = (out ?? {}) as T & { pings?: unknown };
    const pings = Array.isArray(named) ? named.filter((p): p is string => typeof p === 'string') : [];
    if (pings.length) ping(pings);
    return { ok: true, ...(rest as T) };
  } catch (e) {
    return { ok: false, message: refusal(e), stale: e instanceof DbError && /bill (has )?changed/i.test(e.message) };
  }
}

/** One line of a waiter's order: a dish, how many, and a note for the kitchen. */
export interface OrderLineInput {
  dish_id: string;
  qty: number;
  note: string | null;
}
/** One part of a payment, in paise. Tendered only for cash. */
export interface PaymentPart {
  method: PaymentMethod;
  amount_kobo: number;
  tip_kobo: number;
  tendered_kobo: number | null;
}

export const acceptOrder = (by: string, order: number, covers: number | null) =>
  change<{ visit_id: string }>('accept_guest_order', { p_order: order, p_by: by, p_covers: covers });
export const declineOrder = (by: string, order: number, reason: string) =>
  change('decline_guest_order', { p_order: order, p_by: by, p_reason: reason });
export const placeStaffOrder = (
  by: string,
  table: string,
  lines: OrderLineInput[],
  covers: number | null,
  note: string | null,
  key: string,
) =>
  change<{ order_id: number; visit_id: string }>('place_staff_order', {
    p_table: table,
    p_by: by,
    p_lines: lines,
    p_covers: covers,
    p_note: note,
    p_key: key,
  });
export const startTicket = (by: string, ticket: number) => change('start_ticket', { p_ticket: ticket, p_by: by });
export const readyTicket = (by: string, ticket: number) => change('ready_ticket', { p_ticket: ticket, p_by: by });
export const serveLines = (by: string, lines: number[]) => change('serve_lines', { p_lines: lines, p_by: by });
export const cancelLine = (by: string, line: number, reason: string) =>
  change('cancel_line', { p_line: line, p_by: by, p_reason: reason });
export const requestVoid = (by: string, line: number, reason: string) =>
  change<{ void_id: number; status: ApprovalStatus }>('request_void', { p_line: line, p_by: by, p_reason: reason });
export const decideVoid = (by: string, id: number, approve: boolean, note: string | null) =>
  change('decide_void', { p_void: id, p_by: by, p_approve: approve, p_note: note });
export const requestDiscount = (by: string, visit: string, line: number | null, amount: number, reason: string) =>
  change<{ discount_id: number; status: ApprovalStatus; needs_owner: boolean }>('request_discount', {
    p_visit: visit,
    p_by: by,
    p_line: line,
    p_amount_kobo: amount,
    p_reason: reason,
  });
export const decideDiscount = (by: string, id: number, approve: boolean, note: string | null) =>
  change('decide_discount', { p_discount: id, p_by: by, p_approve: approve, p_note: note });
export const withdrawDiscount = (by: string, id: number) => change('withdraw_discount', { p_discount: id, p_by: by });
export const takePayment = (by: string, visit: string, rev: number, parts: PaymentPart[], key: string) =>
  change<{ invoice_no: string | null; total_kobo: number; change_kobo: number | null }>('take_payment', {
    p_visit: visit,
    p_by: by,
    p_rev: rev,
    p_parts: parts,
    p_key: key,
  });
export const reopenBill = (by: string, visit: string, reason: string) =>
  change('reopen_bill', { p_visit: visit, p_by: by, p_reason: reason });
export const setDishAvailable = (by: string, dish: string, available: boolean) =>
  change('set_dish_available', { p_dish: dish, p_by: by, p_available: available });
