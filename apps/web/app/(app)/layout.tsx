import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { AppShell } from '@/components/kanjo/shell/app-shell';
import { canResolve, getViewer, has } from '@/server/session';
import { waiting } from '@/server/waiting';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const v = await getViewer();
  if (!v) redirect('/login');
  if (!v.outlet) redirect('/ended');
  if (v.mustChangePin && !v.readOnly) redirect('/set-pin'); // a temporary PIN opens nothing until they pick their own
  // Each tab counts what waits for this person (read through waiting(), which Today's "Needs you" reads too): the GM's
  // what waits for the GM, the owner's what waits for them. A delivery that didn't come counts on the GM's Orders tab for the
  // rest of the day; supplier payments due soon count on Payments, for the owner and the GM, until paid.
  const isOwner = has(v, 'owner');
  const w = await waiting(v.person.id, v.outlet.id, isOwner, canResolve(v), has(v, 'owner', 'accountant'));
  const counts = {
    exceptions: w.bills.length,
    orders: w.orders.length + (isOwner ? 0 : w.missed.length),
    requests: w.requests.length,
    suppliers: w.suppliers.length,
    payments: w.due.length,
    costs: w.costs.length,
    adjustments: w.adjustments.length,
    reconcile: w.differences.length,
    notifications: w.unread + (isOwner ? w.due.length : 0),
  };
  const badges = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
  return (
    <AppShell viewer={{ ...v, outlet: v.outlet }} badges={badges}>
      {children}
    </AppShell>
  );
}
