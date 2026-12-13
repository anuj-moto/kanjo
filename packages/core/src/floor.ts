/**
 * The floor: table service at an outlet that runs tables. The statuses the database keeps for visits, orders, order
 * lines, station tickets, voids and discounts, and payments, each with the words a screen shows for it, and the state a
 * table shows on the Floor board. No bill maths here: that lives only in the database.
 */

/** A table's visit: open while guests are at the table, then paid, or closed with nothing ordered. */
export type VisitStatus = 'open' | 'paid' | 'empty';
/** An order: every guest order waits for a waiter, who accepts or declines it; a guest can cancel one still waiting. */
export type OrderStatus = 'waiting' | 'accepted' | 'declined' | 'cancelled';
/**
 * One unit of a dish on an order. `waiting` while its order waits for a waiter, `new` once accepted (straight to `ready`
 * when the dish needs no preparation), `preparing` once its ticket is started, then `ready` and `served`. `cancelled`
 * (before Start, or its order declined or cancelled) and `voided` (after Start, approved) are final.
 */
export type LineStatus = 'waiting' | 'new' | 'preparing' | 'ready' | 'served' | 'cancelled' | 'voided';
/** One order at one station: Start and Ready act on the whole ticket. */
export type TicketStatus = 'new' | 'preparing' | 'ready' | 'served';
/** A void or a discount asked for by a waiter and decided by a manager (the owner, over the business's discount limit). */
export type ApprovalStatus = 'requested' | 'approved' | 'refused';
/** How a part of a bill is paid. UPI counts with bank transfers. */
export type PaymentMethod = 'cash' | 'card' | 'upi_transfer';

export const VISIT_STATUSES = ['open', 'paid', 'empty'] as const satisfies readonly VisitStatus[];
export const ORDER_STATUSES = [
  'waiting',
  'accepted',
  'declined',
  'cancelled',
] as const satisfies readonly OrderStatus[];
export const LINE_STATUSES = [
  'waiting',
  'new',
  'preparing',
  'ready',
  'served',
  'cancelled',
  'voided',
] as const satisfies readonly LineStatus[];
export const TICKET_STATUSES = ['new', 'preparing', 'ready', 'served'] as const satisfies readonly TicketStatus[];
export const APPROVAL_STATUSES = ['requested', 'approved', 'refused'] as const satisfies readonly ApprovalStatus[];
export const PAYMENT_METHODS = ['cash', 'card', 'upi_transfer'] as const satisfies readonly PaymentMethod[];

export const VISIT_STATUS_LABEL: Record<VisitStatus, string> = {
  open: 'Open',
  paid: 'Paid',
  empty: 'Closed, nothing ordered',
};
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  waiting: 'Waiting',
  accepted: 'Accepted',
  declined: 'Declined',
  cancelled: 'Cancelled',
};
export const LINE_STATUS_LABEL: Record<LineStatus, string> = {
  waiting: 'Waiting',
  new: 'New',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  cancelled: 'Cancelled',
  voided: 'Voided',
};
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  new: 'New',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
};
export const APPROVAL_STATUS_LABEL: Record<ApprovalStatus, string> = {
  requested: 'Waiting for approval',
  approved: 'Approved',
  refused: 'Refused',
};
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  upi_transfer: 'UPI or transfer',
};

/** A live line counts toward the bill and the kitchen: anything but waiting for a waiter, cancelled or voided. */
export const isLiveLine = (status: LineStatus) => status !== 'waiting' && status !== 'cancelled' && status !== 'voided';

/** What a table shows on the Floor board. */
export type TableState = 'free' | 'order_waiting' | 'preparing' | 'ready' | 'served' | 'bill_asked';
export const TABLE_STATES = [
  'free',
  'order_waiting',
  'preparing',
  'ready',
  'served',
  'bill_asked',
] as const satisfies readonly TableState[];
export const TABLE_STATE_LABEL: Record<TableState, string> = {
  free: 'Free',
  order_waiting: 'Order waiting',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  bill_asked: 'Asked for the bill',
};

export interface TableStateInput {
  /** The table's visit, if it has one; only an open visit counts. */
  visit: { status: VisitStatus; billAskedAt: string | null } | null;
  /** Orders at the table still waiting for a waiter, from a joined phone or not. */
  waitingOrders: number;
  /** The open visit's order lines, any status: only live ones count. */
  lines: readonly { status: LineStatus }[];
}

/**
 * The table's state on the Floor board, most urgent first: an order waiting for a waiter (even before the table has a
 * visit); then, at an open visit, the bill asked for; a dish ready to take out; a dish new or being prepared; and
 * otherwise served (every live dish served, or nothing ordered yet). No open visit and no waiting order: free.
 */
export function tableState({ visit, waitingOrders, lines }: TableStateInput): TableState {
  if (waitingOrders > 0) return 'order_waiting';
  if (visit?.status !== 'open') return 'free';
  if (visit.billAskedAt) return 'bill_asked';
  const live = lines.filter((l) => isLiveLine(l.status));
  if (live.some((l) => l.status === 'ready')) return 'ready';
  if (live.some((l) => l.status === 'new' || l.status === 'preparing')) return 'preparing';
  return 'served';
}
