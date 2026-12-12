'use client';
import { useMemo, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import {
  BellRing,
  ChefHat,
  Circle,
  CircleCheck,
  HandPlatter,
  Plus,
  ReceiptIndianRupee,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { TABLE_STATE_LABEL, type TableState } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import type { BillAsked, Board, BoardTable, ReadyAtTable } from '@/server/floor';
import { FloorAlerts } from '@/components/kanjo/floor/alerts';
import { LineGroups } from '@/components/kanjo/floor/line-groups';
import { agoText, floorAlertItems, minutesBetween, plural, sinceText, tableName } from '@/components/kanjo/floor/lines';
import { useArmed } from '@/components/kanjo/floor/use-armed';
import { useFeed, useNow, type LiveConfig } from '@/components/kanjo/floor/use-feed';
import { useWakeLock } from '@/components/kanjo/floor/use-wake-lock';
import { Money } from '@/components/kanjo/money';
import { EmptyNote, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from 'cn';
import { markServed } from './actions';
import { ApprovalCard } from './approvals';
import { WaitingOrderCard } from './waiting-order';

/** Each table state's tone and icon: colour is never the only signal, the word and the icon carry it too. */
const STATE_LOOK: Record<TableState, { tone: Tone; icon: LucideIcon; card: string }> = {
  order_waiting: { tone: 'wait', icon: BellRing, card: 'border-warning/50 bg-warning-soft/40' },
  bill_asked: { tone: 'info', icon: ReceiptIndianRupee, card: 'border-brand/40 bg-brand-soft/40' },
  ready: { tone: 'ok', icon: HandPlatter, card: 'border-success/50 bg-success-soft/40' },
  preparing: { tone: 'quiet', icon: ChefHat, card: '' },
  served: { tone: 'quiet', icon: CircleCheck, card: '' },
  free: { tone: 'quiet', icon: Circle, card: 'border-dashed bg-transparent shadow-none' },
};

/**
 * The Floor: every table and its state, and what needs someone first: new orders, food ready, bills asked for, approvals.
 * The sections stay in place when empty (a line says so), so one filling up doesn't move the others under a finger, and
 * a card that has just arrived keeps its buttons disabled for a moment (useArmed). The screen stays on while open.
 */
export function FloorBoard({ initial, config, channels }: { initial: Board; config: LiveConfig; channels: string[] }) {
  const { data, refetch, connected } = useFeed('/floor/feed', initial, config, channels);
  const now = useNow();
  const awake = useWakeLock();
  const done = () => {
    void refetch();
  };

  const alerts = useMemo(() => floorAlertItems(data), [data]);

  const approvals = data.manager ? data.voids.length + data.discounts.length : 0;
  // A waiter sees the discounts they asked for that still wait, to withdraw one.
  const myDiscounts = data.manager ? [] : data.discounts.filter((x) => x.mine);
  const needs = data.orders.length + data.ready.length + data.bills.length + approvals;
  const live = `${connected ? ' Live.' : ''}${awake ? ' Screen stays on.' : ''}`;

  return (
    <div>
      <PageHeader
        wide
        title="Floor"
        subtitle={needs ? `${plural(needs, 'thing needs', 'things need')} someone.${live}` : `Nothing waiting.${live}`}
        action={
          data.readOnly ? undefined : (
            <Button asChild>
              <Link href="/floor/take">
                <Plus aria-hidden />
                Take an order
              </Link>
            </Button>
          )
        }
      />
      <FloorAlerts items={alerts} className="-mt-3 mb-6" banner />

      <Section
        title="New orders"
        aside={data.orders.length ? `${data.orders.length}` : undefined}
        description="Check them with the guests, then accept or decline."
      >
        <div aria-live="polite" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.orders.length ? (
            data.orders.map((o) => <WaitingOrderCard key={o.id} order={o} readOnly={data.readOnly} onDone={done} />)
          ) : (
            <Quiet>No new orders.</Quiet>
          )}
        </div>
      </Section>

      <Section
        title="Food ready"
        aside={data.ready.length ? `${data.ready.length}` : undefined}
        description="Take it out, then mark it served."
      >
        <div aria-live="polite" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.ready.length ? (
            data.ready.map((r) => (
              <ReadyCard key={r.visitId} ready={r} now={now} readOnly={data.readOnly} onDone={done} />
            ))
          ) : (
            <Quiet>Nothing ready to take out.</Quiet>
          )}
        </div>
      </Section>

      <Section title="Asked for the bill" aside={data.bills.length ? `${data.bills.length}` : undefined}>
        <div aria-live="polite" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.bills.length ? (
            data.bills.map((b) => <BillAskedCard key={b.visitId} bill={b} now={now} />)
          ) : (
            <Quiet>No table has asked for the bill.</Quiet>
          )}
        </div>
      </Section>

      {data.manager ? (
        <Section
          title="To approve"
          aside={approvals ? `${approvals}` : undefined}
          description="Voids of dishes the kitchen started, and discounts."
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.voids.map((x) => (
              <ApprovalCard
                key={`v${x.id}`}
                kind="void"
                id={x.id}
                title={`Void: ${x.lineName}, ${tableName(x.tableLabel)}`}
                needsOwner={false}
                mine={false}
                manager={data.manager}
                owner={data.owner}
                readOnly={data.readOnly}
                onDone={done}
              >
                <p>“{x.reason}”</p>
                <p>
                  Asked by {x.by}, {x.atClock}
                </p>
              </ApprovalCard>
            ))}
            {data.discounts.map((x) => (
              <ApprovalCard
                key={`d${x.id}`}
                kind="discount"
                id={x.id}
                title={`Discount: ${tableName(x.tableLabel)}`}
                needsOwner={x.needsOwner}
                mine={x.mine}
                manager={data.manager}
                owner={data.owner}
                readOnly={data.readOnly}
                onDone={done}
              >
                <p>
                  <Money kobo={x.amount_kobo} className="font-semibold text-foreground" /> off{' '}
                  {x.lineName ?? 'the whole bill'}
                </p>
                <p>“{x.reason}”</p>
                <p>
                  Asked by {x.by}, {x.atClock}
                </p>
              </ApprovalCard>
            ))}
            {approvals ? null : <Quiet>Nothing to approve.</Quiet>}
          </div>
        </Section>
      ) : myDiscounts.length ? (
        <Section
          title="Your discounts waiting"
          aside={`${myDiscounts.length}`}
          description="Waiting for the GM or the owner. Withdraw one the table no longer needs."
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {myDiscounts.map((x) => (
              <ApprovalCard
                key={`d${x.id}`}
                kind="discount"
                id={x.id}
                title={`Discount: ${tableName(x.tableLabel)}`}
                needsOwner={x.needsOwner}
                mine
                manager={false}
                owner={false}
                readOnly={data.readOnly}
                onDone={done}
              >
                <p>
                  <Money kobo={x.amount_kobo} className="font-semibold text-foreground" /> off{' '}
                  {x.lineName ?? 'the whole bill'}
                </p>
                <p>“{x.reason}”</p>
                <p>
                  Asked by {x.by}, {x.atClock}
                </p>
              </ApprovalCard>
            ))}
          </div>
        </Section>
      ) : null}

      <Section
        title="Tables"
        aside={
          data.tables.length
            ? plural(data.tables.filter((t) => t.state !== 'free').length, 'table open', 'tables open')
            : undefined
        }
      >
        {data.tables.length ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {data.tables.map((t) => (
              <li key={t.id}>
                <TableCard t={t} now={now} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNote icon={HandPlatter}>No tables yet. The GM or the owner adds them under Tables.</EmptyNote>
        )}
      </Section>
    </div>
  );
}

/** An empty section's one line, so the section keeps its place. */
function Quiet({ children }: { children: ReactNode }) {
  return (
    <p className="col-span-full rounded-xl border border-dashed px-4 py-3 text-sm text-muted-foreground">{children}</p>
  );
}

function BillAskedCard({ bill, now }: { bill: BillAsked; now: number | null }) {
  const armed = useArmed();
  return (
    <article className="flex items-center gap-3 rounded-2xl border-2 border-brand/30 bg-card p-4">
      <ReceiptIndianRupee aria-hidden className="size-6 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <h3 className="font-bold">{tableName(bill.tableLabel)}</h3>
        <p className="text-sm text-muted-foreground">
          Asked at {bill.atClock}
          {now ? `, ${agoText(minutesBetween(bill.at, now))}` : ''}
        </p>
      </div>
      {/* Just arrived: a disabled button for a moment, then the link. */}
      {armed ? (
        <Button asChild size="lg">
          <Link href={`/floor/visit/${bill.visitId}`}>Show bill</Link>
        </Button>
      ) : (
        <Button size="lg" disabled>
          Show bill
        </Button>
      )}
    </article>
  );
}

function TableCard({ t, now }: { t: BoardTable; now: number | null }) {
  const look = STATE_LOOK[t.state];
  const href = t.visit
    ? `/floor/visit/${t.visit.id}`
    : t.firstOrder
      ? `#order-${t.firstOrder}`
      : `/floor/take?table=${t.id}`;
  const detail = [
    t.ready ? `${t.ready} ready` : null,
    t.preparing ? `${t.preparing} on the way` : null,
    t.served && !t.ready && !t.preparing ? `${t.served} served` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Link
      href={href}
      aria-label={`${tableName(t.label)}: ${TABLE_STATE_LABEL[t.state]}`}
      className={cn(
        'flex min-h-32 flex-col justify-between gap-2 rounded-2xl bg-card p-5 transition-colors hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none',
        look.card,
      )}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="text-2xl font-bold tracking-[-0.02em]">{t.label}</span>
        {t.visit?.covers ? (
          <span className="text-sm text-muted-foreground">{plural(t.visit.covers, 'guest', 'guests')}</span>
        ) : t.seats && !t.visit ? (
          <span className="text-sm text-muted-foreground">{plural(t.seats, 'seat', 'seats')}</span>
        ) : null}
      </span>
      <span className="space-y-1">
        <StatusBadge tone={look.tone} icon={look.icon}>
          {TABLE_STATE_LABEL[t.state]}
        </StatusBadge>
        {detail ? <span className="block text-sm text-muted-foreground">{detail}</span> : null}
        {t.visit ? (
          <span className="block text-xs text-muted-foreground">
            Open since {t.visit.openedClock}
            {now ? `, ${sinceText(minutesBetween(t.visit.opened_at, now))}` : ''}
          </span>
        ) : null}
      </span>
    </Link>
  );
}

function ReadyCard({
  ready,
  now,
  readOnly,
  onDone,
}: {
  ready: ReadyAtTable;
  now: number | null;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [busy, start] = useTransition();
  const armed = useArmed();
  const table = tableName(ready.tableLabel);
  const serve = () =>
    start(async () => {
      try {
        const r = await markServed(ready.ids);
        if (!r.ok) toast.error(r.message);
        else toast.success(`Served: ${table}`);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <article aria-label={`Food ready for ${table}`} className="rounded-2xl border-2 border-success/40 bg-card p-4">
      <header className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-lg font-bold">
          <Link href={`/floor/visit/${ready.visitId}`} className="hover:underline">
            {table}
          </Link>
        </h3>
        {now && ready.since ? (
          <span className="text-sm text-muted-foreground">Ready {agoText(minutesBetween(ready.since, now))}</span>
        ) : null}
      </header>
      <LineGroups groups={ready.groups} />
      <Button size="lg" className="mt-4 w-full" disabled={busy || readOnly || !armed} onClick={serve}>
        {busy ? <Spinner aria-hidden /> : <HandPlatter aria-hidden />}Mark served
      </Button>
    </article>
  );
}
