import Link from 'next/link';
import {
  Bell,
  Camera,
  ChevronRight,
  ClipboardList,
  Keyboard,
  MessageSquare,
  MessageSquarePlus,
  PackageX,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { cn } from 'cn';
import { myBills } from '@/server/documents';
import { notices } from '@/server/notifications';
import { expectedDeliveries, listOrders } from '@/server/orders';
import { listRequests } from '@/server/requests';
import { canOrder, canReceive, has, requireViewer, today } from '@/server/session';
import { clock, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { OrderCard } from '@/components/kanjo/orders/order-card';
import { EmptyNote, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { RequestCard } from '../requests/request-card';

function Action({
  href,
  icon: Icon,
  title,
  note,
  primary,
}: {
  href: string;
  icon: LucideIcon;
  title: string;
  note: string;
  primary?: boolean;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'flex min-h-32 flex-col justify-between rounded-2xl border p-4 shadow-card transition-[background-color,transform] duration-150 last:odd:col-span-2 active:scale-[0.98]',
        'border-border/70 bg-card hover:bg-accent/40',
        primary && 'border-primary/30',
      )}
    >
      <span
        className={cn(
          'grid size-11 place-items-center rounded-md',
          primary ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground/80',
        )}
      >
        <Icon aria-hidden className="size-5" />
      </span>
      <span>
        <span className="block text-[1.0625rem] font-bold">{title}</span>
        <span className="block text-sm text-muted-foreground">{note}</span>
      </span>
    </Link>
  );
}

/** Staff start here: what to do now, what's coming today, and where their bills, orders and requests stand. */
export default async function Home() {
  const v = await requireViewer((v) => has(v, 'staff'));
  const day = today();
  const receives = canReceive(v),
    orders = canOrder(v);
  const [deliveries, bills, requests, myOrders, news] = await Promise.all([
    receives ? expectedDeliveries(v.person.id, v.outlet.id) : Promise.resolve([]),
    receives ? myBills(v.person.id, v.outlet.id) : Promise.resolve([]),
    listRequests(v.person.id, v.outlet.id, `&created_by=eq.${v.person.id}`),
    orders ? listOrders(v.person.id, v.outlet.id, `&created_by=eq.${v.person.id}&limit=4`) : Promise.resolve([]),
    notices(v.person.id, v.outlet.id, 3),
  ]);
  const hour = Number(
    new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const todays = bills.filter((b) => (b.business_date ?? b.created_at.slice(0, 10)) === day && b.status !== 'draft');
  const waiting = bills.filter((b) => b.status === 'exception');
  const toCome = deliveries.filter((d) => d.status === 'expected');
  const openRequests = requests.filter((r) => r.status !== 'done' && r.status !== 'rejected').slice(0, 4);
  const unread = news.filter((n) => !n.read_at);

  return (
    <div className="max-w-2xl">
      <header className="mb-6 pt-1">
        <p className="text-[0.9375rem] font-medium text-muted-foreground">
          {longDate(day)} at {v.outlet.name}
        </p>
        <h1 className="mt-1 font-title text-2xl font-semibold">
          {greeting}, {plainName(v.person.display_name)}
        </h1>
        <p className="mt-2 text-[0.9375rem] text-muted-foreground">
          {toCome.length || waiting.length
            ? `${[toCome.length ? `${toCome.length} ${toCome.length === 1 ? 'delivery' : 'deliveries'} to come` : '', waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'bill' : 'bills'} waiting` : ''].filter(Boolean).join(', ')}.`
            : 'All clear for now.'}
        </p>
      </header>

      <div className="grid grid-cols-2 gap-3">
        {receives ? (
          <Action href="/receive" icon={Camera} title="Receive a bill" note="Photo first, then the total" primary />
        ) : null}
        {orders ? (
          <Action
            href="/order"
            icon={ClipboardList}
            title="Order for the kitchen"
            note="Goes to the GM"
            primary={!receives}
          />
        ) : null}
        {receives ? (
          <Action href="/record?type=bill" icon={Keyboard} title="Type a bill in" note="When there’s no photo" />
        ) : null}
        <Action
          href="/record?type=request"
          icon={MessageSquarePlus}
          title="Ask for something"
          note="Gas, cleaning, a repair"
        />
      </div>

      {unread.length ? (
        <Link
          href="/notifications"
          className="mt-4 flex items-center gap-3 rounded-xl border border-brand/20 bg-brand-soft p-4 text-brand"
        >
          <Bell aria-hidden className="size-5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{unread[0]!.title}</span>
            <span className="block truncate text-sm">
              {unread[0]!.body}
              {unread.length > 1 ? ` (and ${unread.length - 1} more)` : ''}
            </span>
          </span>
          <ChevronRight aria-hidden className="size-5 shrink-0" />
        </Link>
      ) : null}

      {receives ? (
        <Section
          title="Deliveries today"
          aside={deliveries.length ? (toCome.length ? `${toCome.length} to come` : 'All done') : undefined}
        >
          {deliveries.length ? (
            <ul className="divide-y overflow-hidden rounded-2xl bg-card">
              {deliveries.map((d) => (
                <li key={d.order_id}>
                  <Link
                    href="/receive"
                    className="flex items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-accent/50"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
                      {d.status === 'didnt_come' ? (
                        <PackageX aria-hidden className="size-5" />
                      ) : (
                        <Truck aria-hidden className="size-5" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{d.supplierName}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {d.priced ? <Money kobo={d.total_kobo} /> : 'Not priced'}
                        {d.sentAt ? ', confirmed with the supplier' : ''}
                      </span>
                    </span>
                    {d.status === 'received' ? (
                      <StatusBadge tone="ok">Received</StatusBadge>
                    ) : d.status === 'didnt_come' ? (
                      <StatusBadge tone="stop">Didn&apos;t come</StatusBadge>
                    ) : (
                      <StatusBadge tone="wait">Expected</StatusBadge>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyNote icon={Truck}>No deliveries expected today.</EmptyNote>
          )}
        </Section>
      ) : null}

      {receives ? (
        <Section
          title="My bills today"
          aside={
            <Link href="/bills" className="font-semibold text-brand">
              All bills
            </Link>
          }
        >
          <div className="grid grid-cols-3 gap-3">
            {[
              ['Posted', todays.filter((b) => b.status === 'posted').length, 'text-success'],
              ['Waiting', waiting.length, 'text-warning'],
              ['Not posted', todays.filter((b) => b.status === 'rejected').length, 'text-destructive'],
            ].map(([label, n, tone]) => (
              <Link
                key={label as string}
                href="/bills"
                className="rounded-2xl bg-card p-3.5 transition-colors hover:bg-accent/40"
              >
                <span
                  className={cn(
                    'block text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] figures',
                    n ? (tone as string) : 'text-muted-foreground',
                  )}
                >
                  {n}
                </span>
                <span className="text-sm text-muted-foreground">{label}</span>
              </Link>
            ))}
          </div>
          {waiting.some((b) =>
            b.exceptions.some((x) => x.status === 'open' && x.reasons[0]?.startsWith('Typed in by hand')),
          ) ? (
            <p className="mt-2 px-1 text-sm text-muted-foreground">
              A bill you typed in has no photo yet. Add it from{' '}
              <Link href="/bills" className="font-semibold text-brand">
                My bills
              </Link>
              .
            </p>
          ) : null}
        </Section>
      ) : null}

      {orders ? (
        <Section
          title="My orders"
          aside={
            <Link href="/order" className="font-semibold text-brand">
              Order
            </Link>
          }
        >
          {myOrders.length ? (
            <ul className="space-y-2.5">
              {myOrders.map((o) => (
                <li key={o.id}>
                  <OrderCard o={o} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyNote icon={ClipboardList}>No orders yet.</EmptyNote>
          )}
        </Section>
      ) : null}

      <Section
        title="My requests"
        aside={
          <Link href="/requests" className="font-semibold text-brand">
            All requests
          </Link>
        }
      >
        {openRequests.length ? (
          <ul className="space-y-2.5">
            {openRequests.map((r) => (
              <li key={r.id}>
                <RequestCard r={r} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNote icon={MessageSquare}>
            Nothing asked for. Need gas or a repair?{' '}
            <Link href="/record?type=request" className="font-semibold text-brand">
              Ask
            </Link>
            .
          </EmptyNote>
        )}
      </Section>
      {news.length && !unread.length ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Last update {clock(news[0]!.created_at)}: {news[0]!.title}.
        </p>
      ) : null}
    </div>
  );
}
