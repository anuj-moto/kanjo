import Link from 'next/link';
import { CircleCheck, PackageX, Plus, Truck } from 'lucide-react';
import { personNames } from '@/server/books';
import { expectedDeliveries, listOrders, type OrderRow } from '@/server/orders';
import { canOrder, canSeeOrders, has, requireViewer, today } from '@/server/session';
import { clock, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { OrderCard } from '@/components/kanjo/orders/order-card';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';

export default async function Orders() {
  const v = await requireViewer(canSeeOrders);
  const isOwner = has(v, 'owner');
  const isGm = has(v, 'gm') && !isOwner;
  const day = today();
  const [open, approved, expected] = await Promise.all([
    listOrders(v.person.id, v.outlet.id, '&status=in.(submitted,escalated)'),
    listOrders(v.person.id, v.outlet.id, `&status=eq.approved&or=(for_date.gte.${day},standing.is.true)&limit=100`),
    expectedDeliveries(v.person.id, v.outlet.id, day),
  ]);
  const names = await personNames([
    ...[...open, ...approved].map((o) => o.created_by),
    ...expected.map((e) => e.marked_by),
  ]);
  const who = (id: string | null) => (id === v.person.id ? 'you' : plainName(names.get(id ?? '') ?? 'someone'));

  // The GM decides the chef's orders; the owner decides what the GM sent on, and anything the GM placed.
  const mine = open.filter((o) =>
    isOwner ? o.status === 'escalated' : isGm ? o.status === 'submitted' && o.created_by !== v.person.id : false,
  );
  const others = open.filter((o) => !mine.includes(o));
  const standing = approved.filter((o) => o.standing && (o.standing_until === null || o.standing_until >= day));
  const coming = approved.filter((o) => !o.standing && o.for_date > day).reverse();
  const missed = expected.filter((e) => e.status === 'didnt_come');
  const card = (o: OrderRow, own: boolean) => (
    <li key={o.id}>
      <OrderCard o={o} by={who(o.created_by)} mine={own} href={`/orders/${o.id}`} />
    </li>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Orders"
        action={
          canOrder(v) && !v.readOnly ? (
            <Button asChild size="sm">
              <Link href="/order">
                <Plus aria-hidden />
                New
              </Link>
            </Button>
          ) : undefined
        }
      />

      {missed.map((e) => (
        <Link
          key={e.order_id}
          href={`/orders/${e.order_id}`}
          role="alert"
          className="mb-3 flex items-start gap-3 rounded-xl border border-destructive/30 bg-danger-soft p-4 text-destructive transition-colors hover:border-destructive/60"
        >
          <PackageX aria-hidden className="mt-0.5 size-6 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{e.supplierName} didn&apos;t come today</span>
            <span className="block text-sm">
              Marked by {who(e.marked_by)}
              {e.marked_at ? ` at ${clock(e.marked_at)}` : ''}
              {e.note ? `: “${e.note}”` : '.'}
            </span>
          </span>
        </Link>
      ))}

      {isOwner || isGm ? (
        <Section title="Waiting for you" aside={mine.length ? `${mine.length}` : undefined}>
          {mine.length ? (
            <ul className="space-y-2.5">{mine.map((o) => card(o, true))}</ul>
          ) : (
            <EmptyState icon={CircleCheck} title="Nothing waiting">
              {isGm
                ? 'When the chef sends an order, it shows here.'
                : 'When the GM sends an order on to you, it shows here.'}
            </EmptyState>
          )}
        </Section>
      ) : null}
      {others.length ? (
        <Section
          title={isOwner ? 'With the GM' : isGm ? 'With the owner' : 'Waiting for a decision'}
          aside={`${others.length}`}
        >
          <ul className="space-y-2.5">{others.map((o) => card(o, isOwner))}</ul>
        </Section>
      ) : null}

      <Section
        title="Deliveries today"
        aside={
          expected.length
            ? `${expected.filter((e) => e.status !== 'expected').length} of ${expected.length} done`
            : undefined
        }
      >
        {expected.length ? (
          <ListCard>
            <ul className="divide-y">
              {expected.map((e) => (
                <li key={e.order_id}>
                  <Link
                    href={`/orders/${e.order_id}`}
                    className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{e.supplierName}</span>
                      <span className="block text-sm text-muted-foreground">
                        {e.standing ? 'Standing order' : 'Ordered for today'},{' '}
                        {e.priced ? <Money kobo={e.total_kobo} /> : 'not fully priced'}
                      </span>
                    </span>
                    {e.status === 'received' ? (
                      <StatusBadge tone="ok">Received</StatusBadge>
                    ) : e.status === 'didnt_come' ? (
                      <StatusBadge tone="stop">Didn&apos;t come</StatusBadge>
                    ) : (
                      <StatusBadge tone="wait">Expected</StatusBadge>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </ListCard>
        ) : (
          <EmptyState icon={Truck} title="No deliveries expected today">
            Approved orders for today, and standing orders, show here.
          </EmptyState>
        )}
      </Section>

      {standing.length ? (
        <Section title="Standing orders" aside={`${standing.length}`}>
          <ul className="space-y-2.5">{standing.map((o) => card(o, true))}</ul>
        </Section>
      ) : null}
      {coming.length ? (
        <Section title="Coming up" aside={`${coming.length}`}>
          <ul className="space-y-2.5">{coming.map((o) => card(o, true))}</ul>
        </Section>
      ) : null}
    </div>
  );
}
