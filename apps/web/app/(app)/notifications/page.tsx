import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import {
  Banknote,
  Bell,
  CalendarCheck,
  ChevronRight,
  ClipboardCheck,
  Coins,
  HandPlatter,
  PackageX,
  ReceiptText,
  Scale,
  ShieldAlert,
  Store,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { cn } from 'cn';
import { dueAlerts, notices } from '@/server/notifications';
import { has, requireViewer } from '@/server/session';
import { clock, dayOf, longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { MarkRead } from './mark-read';

const ICON: Record<string, LucideIcon> = {
  order: ClipboardCheck,
  request: ReceiptText,
  bill: ShieldAlert,
  delivery: PackageX,
  supplier: Store,
  payment: Wallet,
  day: CalendarCheck,
  cash: Coins,
  cost: Wallet,
  adjustment: Scale,
  floor: HandPlatter,
};

export default async function Notifications() {
  const v = await requireViewer();
  const [list, due] = await Promise.all([
    notices(v.person.id, v.outlet.id),
    has(v, 'owner') ? dueAlerts(v.person.id, v.outlet.id) : Promise.resolve([]),
  ]);
  const unread = list.filter((n) => !n.read_at).length;

  return (
    <div className="max-w-2xl">
      <PageHeader title="Notifications" />
      {!v.readOnly ? <MarkRead unread={unread} /> : null}
      {due.length ? (
        <Section
          title="Payments due"
          aside={
            <Link href="/payments" className="font-semibold text-brand">
              Pay
            </Link>
          }
        >
          <ul className="space-y-2.5">
            <Fold show={4} noun={['payment', 'payments']}>
              {due.map((d) => (
                <li key={d.documentId}>
                  <Link
                    href="/payments"
                    className={cn(
                      'flex items-center gap-3 rounded-xl border p-3.5',
                      d.when === 'overdue'
                        ? 'border-destructive/30 bg-danger-soft text-destructive'
                        : 'border-warning/30 bg-warning-soft text-warning',
                    )}
                  >
                    <Banknote aria-hidden className="size-5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">
                        {d.supplier}
                        {d.invoiceNo ? ` ${d.invoiceNo}` : ''}: <Money kobo={d.outstanding} />
                      </span>
                      <span className="block text-sm">
                        {d.when === 'overdue'
                          ? `Overdue since ${longDate(d.dueDate)}`
                          : d.when === 'today'
                            ? 'Due today'
                            : 'Due tomorrow'}
                        . Stays here until it’s paid.
                      </span>
                    </span>
                    <ChevronRight aria-hidden className="size-5 shrink-0" />
                  </Link>
                </li>
              ))}
            </Fold>
          </ul>
        </Section>
      ) : null}
      <Section title={due.length ? 'Recent' : 'Latest'}>
        {list.length ? (
          <ul className="divide-y overflow-hidden rounded-2xl bg-card">
            <Fold show={10} className="px-4">
              {list.map((n) => {
                const Icon = ICON[n.kind] ?? ClipboardCheck;
                const body = (
                  <>
                    <span
                      className={cn(
                        'grid size-10 shrink-0 place-items-center rounded-md',
                        n.read_at ? 'bg-muted text-muted-foreground' : 'bg-muted text-foreground',
                      )}
                    >
                      <Icon aria-hidden className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={cn('truncate', n.read_at ? 'font-medium' : 'font-semibold')}>{n.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {dayOf(new Date(n.created_at))} {clock(n.created_at)}
                        </span>
                      </span>
                      {n.body ? <span className="mt-0.5 block text-sm text-muted-foreground">{n.body}</span> : null}
                    </span>
                    {!n.read_at ? (
                      <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" aria-label="New" />
                    ) : null}
                  </>
                );
                return (
                  <li key={n.id}>
                    {n.link ? (
                      <Link
                        href={n.link}
                        className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/60"
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className="flex items-start gap-3 px-4 py-3.5">{body}</div>
                    )}
                  </li>
                );
              })}
            </Fold>
          </ul>
        ) : (
          <EmptyState icon={Bell} title="Nothing new">
            You’ll be told here when an order, a request or a bill of yours moves.
          </EmptyState>
        )}
      </Section>
    </div>
  );
}
