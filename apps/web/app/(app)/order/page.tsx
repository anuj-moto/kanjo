
import { ClipboardList } from 'lucide-react';
import { readerEnabled } from '@ki/reader';
import { select } from '@/server/db';
import { listOrders, pricesBySupplier } from '@/server/orders';
import { canOrder, canSeeOrders, has, requireViewer, today } from '@/server/session';
import { longDate } from '@/components/ki/format';
import { OrderCard } from '@/components/ki/orders/order-card';
import { EmptyState, PageHeader, Section } from '@/components/ki/primitives';
import { Compose } from './compose';

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function Order() {
  const v = await requireViewer(canOrder);
  const day = today();
  const [suppliers, prices, mine] = await Promise.all([
    select<{ id: string; name: string }>({ personId: v.person.id }, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&active=is.true&order=name`),
    pricesBySupplier(v.outlet.id),
    listOrders(v.person.id, v.outlet.id, `&created_by=eq.${v.person.id}&limit=20`),
  ]);
  const days = [0, 1, 2].map((n) => {
    const date = addDays(day, n);
    return { date, label: n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : longDate(date).split(' ')[0]!, sub: longDate(date) };
  });
  const sendsTo = has(v, 'owner') ? 'self' : has(v, 'gm') ? 'owner' : 'gm';
  const canOpen = canSeeOrders(v);

  return (
    <div className="max-w-2xl">
      <PageHeader title="Order"
        subtitle={sendsTo === 'gm' ? 'What the kitchen needs from each supplier. The GM approves it, then it goes to the supplier.'
          : 'An order for the kitchen. Prices come from the last approved bill of each item.'} />
      <Compose suppliers={suppliers} prices={prices} days={days} readerOn={readerEnabled()} sendsTo={sendsTo} readOnly={v.readOnly} />
      <Section title="Your orders" className="mt-10">
        {mine.length ? (
          <ul className="space-y-2.5">
            {mine.map((o) => (
              <li key={o.id}>
                <OrderCard o={o} href={canOpen ? `/orders/${o.id}` : undefined} />
                {o.status === 'rejected' && o.note ? <p className="mt-1 px-1 text-sm text-destructive">Rejected: &ldquo;{o.note}&rdquo;</p> : null}
              </li>
            ))}
          </ul>
        ) : <EmptyState icon={ClipboardList} title="No orders yet">Orders you send show here with where they stand.</EmptyState>}
      </Section>
    </div>
  );
}
