import { cache } from 'react';
import { reconItems } from './accountant';
import { listAdjustments } from './adjustments';
import { listCosts, ownerIsApprover } from './costs';
import { openExceptions } from './exceptions';
import { dueAlerts, unreadCount } from './notifications';
import { expectedDeliveries, listOrders } from './orders';
import { listRequests } from './requests';
import { supplierDirectory } from './suppliers';

/**
 * Everything waiting on one person at one outlet: the menu's badges and the top of Today read this, so they always
 * agree. The owner's queue is what was sent up to them; the GM's is what the team sent and what didn't come. Read once per
 * request (keyed by plain values, so the layout and the screen share it).
 */
export const waiting = cache(
  async (me: string, outletId: string, isOwner: boolean, manager: boolean, books: boolean) => {
    const [open, orders, deliveries, requests, suppliers, due, unread, costs, adjustments, differences, noGm] =
      await Promise.all([
        manager ? openExceptions(me, outletId) : Promise.resolve([]),
        manager ? listOrders(me, outletId, '&status=in.(submitted,escalated)') : Promise.resolve([]),
        manager ? expectedDeliveries(me, outletId) : Promise.resolve([]),
        manager ? listRequests(me, outletId, '&status=in.(submitted,escalated)') : Promise.resolve([]),
        isOwner ? supplierDirectory(me, outletId) : Promise.resolve([]),
        manager ? dueAlerts(me, outletId) : Promise.resolve([]), // The owner pays; the GM sees what falls due too
        unreadCount(me, outletId),
        manager ? listCosts(me, outletId) : Promise.resolve([]),
        isOwner ? listAdjustments(me, outletId) : Promise.resolve([]),
        books ? reconItems(me, outletId) : Promise.resolve([]),
        isOwner ? ownerIsApprover(outletId) : Promise.resolve(false),
      ]);
    // What waits for this person, as against what waits for the other manager. Where the outlet has no GM, what would wait
    // for the GM waits for the owner.
    const forMe = <T extends { status: string; created_by: string }>(rows: T[]) =>
      rows.filter((r) =>
        isOwner
          ? r.status === 'escalated' || (noGm && r.status === 'submitted' && r.created_by !== me)
          : r.status === 'submitted' && r.created_by !== me,
      );
    const mine = (role: string) => (isOwner ? role === 'owner' || (noGm && role === 'gm') : role === 'gm');
    return {
      open,
      bills: open.filter((x) => mine(x.assigned_role)),
      billsElsewhere: open.filter((x) => !mine(x.assigned_role)),
      allOrders: orders,
      orders: forMe(orders),
      deliveries,
      missed: deliveries.filter((d) => d.status === 'didnt_come'),
      allRequests: requests,
      requests: forMe(requests),
      suppliers: suppliers.filter((s) => s.approval === 'pending'),
      due,
      costs: costs.filter(
        (c) =>
          c.status === 'proposed' &&
          (isOwner ? c.waits_for === 'owner' || noGm : c.waits_for === 'gm' && c.proposed_by !== me),
      ),
      noGm,
      adjustments: adjustments.filter((a) => a.status === 'proposed'),
      differences: differences.filter((d) => d.status === 'open'),
      unread,
    };
  },
);

export type Waiting = Awaited<ReturnType<typeof waiting>>;
