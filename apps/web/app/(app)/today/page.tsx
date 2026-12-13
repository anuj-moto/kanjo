import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  CalendarDays,
  CalendarX,
  CircleCheck,
  Clock,
  Lock,
  LockOpen,
  PackageX,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { formatRupees, lockTimeLabel, reportNetSales, type Policy } from '@kanjo/core';
import {
  businessDates,
  dayFigures,
  dayLock,
  dayStatus,
  entries,
  personNames,
  seal,
  sealDigits,
  type DayStatus,
} from '@/server/books';
import { select } from '@/server/db';
import { closeState, dayNumbers } from '@/server/close';
import { floorApprovals, type FloorApproval } from '@/server/floor';
import { tableName } from '@/components/kanjo/floor/lines';
import { floorOn, has, requireViewer, today } from '@/server/session';
import { DayInBar, DayNav } from '@/components/kanjo/day-switcher';
import { InOutletBar } from '@/components/kanjo/shell/bar-slot';
import { EntryList } from '@/components/kanjo/entries/entry-list';
import { clock, dayOf, longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, Panel } from '@/components/kanjo/primitives';
import { dayHref, entriesHref } from '@/lib/links';
import { UnlockButton } from './unlock';
import { CloseCard } from './close-card';
import { LockButton } from './lock';
import { Button } from '@/components/ui/button';
import { weekGlance } from '@/server/insights';
import { Sparkline } from '../insights/charts';
import { Status, StatusBadge, type Tone } from '@/components/kanjo/status';
import { QuickActions, SummaryCard, type QuickAction } from '@/components/kanjo/summary-card';
import { NeedsYou, PaymentsDue, type DueRow, type WaitItem } from '@/components/kanjo/needs-you';
import { PaymentsDueSheet, type DueSoon } from '@/components/kanjo/payments-due-sheet';
import { NAV_ICON } from '@/components/kanjo/shell/icons';
import { waiting, type Waiting } from '@/server/waiting';
import { activePolicy } from '@/server/policy';

function dayLine(s: DayStatus): { tone: Tone; icon: LucideIcon; text: string } {
  const lock = s.lockAt ? `${clock(s.lockAt)}, ${dayOf(s.lockAt)}` : null;
  if (s.unlockedUntil)
    return { tone: 'wait', icon: LockOpen, text: `Unlocked by the owner until ${clock(s.unlockedUntil)}` };
  if (s.state === 'final') return { tone: 'ok', icon: CircleCheck, text: 'Final: card settlement matched' };
  if (s.state === 'locked')
    return {
      tone: 'quiet',
      icon: Lock,
      text: lock && s.lockAt && s.lockAt <= new Date() ? `Locked since ${lock}` : 'Locked',
    };
  if (s.state === 'shift_closed')
    return {
      tone: 'ok',
      icon: CircleCheck,
      text: lock ? `Shift closed. Late bills until ${lock}` : 'Shift closed. Open until it is locked',
    };
  return { tone: 'wait', icon: Clock, text: lock ? `Open. Locks ${lock}` : 'Open until it is locked' };
}

function cashNote(diff: number, policy: Policy): { tone: Tone; text: string } {
  const size = Math.abs(diff);
  if (size === 0) return { tone: 'ok', text: 'Matches the count' };
  if (size <= policy.cashTolerance) return { tone: 'ok', text: `Inside ±${formatRupees(policy.cashTolerance)}` };
  if (size <= policy.cashGmLimit) return { tone: 'wait', text: 'The GM explains it' };
  return { tone: 'stop', text: 'The owner decides' };
}

/** One of the four leading figures in the strip: what it is, the figure, a short line under it. With `href` it opens the entries behind it. */
function Kpi({ label, href, note, children }: { label: string; href?: string; note?: ReactNode; children: ReactNode }) {
  const body = (
    <>
      <span className="block truncate label-caps">{label}</span>
      <span className="mt-4 block truncate font-display text-[2.125rem] leading-none font-medium tracking-[-0.03em] figures [&>span]:text-[2.125rem]">
        {children}
      </span>
      {note ? <span className="mt-2.5 block text-xs leading-snug text-muted-foreground">{note}</span> : null}
    </>
  );
  return href ? (
    <Link
      href={href}
      className="block min-w-0 rounded-xl border p-5 transition-colors outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring sm:p-6"
    >
      {body}
    </Link>
  ) : (
    <div className="min-w-0 rounded-xl border p-5 sm:p-6">{body}</div>
  );
}

/** Another figure of the day, as a row: what it is and a line about it on the left, the amount on the right. */
function Figure({
  label,
  href,
  note,
  children,
}: {
  label: string;
  href?: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{label}</span>
        {note ? <span className="block text-[0.8125rem] text-muted-foreground">{note}</span> : null}
      </span>
      <span className="shrink-0 font-semibold figures">{children}</span>
    </>
  );
  return href ? (
    <Link
      href={href}
      aria-label={`${label}: the entries behind it`}
      className="flex min-h-12 items-center gap-3 px-5 py-3 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent"
    >
      {body}
    </Link>
  ) : (
    <div className="flex min-h-12 items-center gap-3 px-5 py-3">{body}</div>
  );
}

const DOT: Record<Tone, string> = {
  ok: 'bg-success',
  wait: 'bg-warning',
  stop: 'bg-destructive',
  quiet: 'bg-muted-foreground',
  info: 'bg-primary',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

/**
 * The day's decisions waiting on this person, most pressing first: a delivery that didn't come, yesterday left unclosed,
 * then what was sent up for a decision. Payments have their own card. Each row uses its screen's icon from the menu.
 */
function needsFor(
  w: Waiting,
  isOwner: boolean,
  o: { yesterday: string; yesterdayOpen: boolean },
  floor: FloorApproval[] = [],
): WaitItem[] {
  const out: WaitItem[] = [];
  if (!isOwner && w.missed.length) {
    out.push({
      key: 'missed',
      icon: PackageX,
      tone: 'stop',
      href: '/orders',
      title: `${plural(w.missed.length, 'delivery', 'deliveries')} didn’t come`,
      note: w.missed.map((d) => d.supplierName).join(', '),
    });
  }
  if (o.yesterdayOpen) {
    out.push({
      key: 'close',
      icon: CalendarX,
      tone: 'stop',
      href: `/close?date=${o.yesterday}`,
      title: 'Yesterday isn’t closed',
      note: `${longDate(o.yesterday)}: report, slip and cash count to check`,
    });
  }
  // A table can't pay while a void or a discount waits: each goes to the table's bill (the owner's are the discounts
  // over the limit, and everything at an outlet with no GM; a GM's, the voids and the discounts within it).
  for (const a of floor) {
    out.push({
      key: a.key,
      icon: NAV_ICON.floor,
      tone: 'wait',
      href: `/floor/visit/${a.visitId}`,
      title: `${a.kind === 'void' ? 'Void' : 'Discount'} to approve at ${tableName(a.tableLabel)}`,
      note: `${a.kind === 'void' ? a.what : `Off ${a.what}`}, asked by ${a.by}: “${a.reason}”`,
      ...(a.amount_kobo !== null ? { amount: a.amount_kobo } : {}),
    });
  }
  if (w.bills.length) {
    out.push({
      key: 'bills',
      icon: NAV_ICON.exceptions,
      tone: 'wait',
      href: '/exceptions',
      title: `${plural(w.bills.length, 'bill', 'bills')} to ${isOwner ? 'approve' : 'check'}`,
      note: 'Not in the books yet',
      amount: sum(w.bills.map((x) => x.documents.amount_kobo ?? 0)),
    });
  }
  if (w.orders.length) {
    out.push({
      key: 'orders',
      icon: NAV_ICON.orders,
      tone: 'wait',
      href: '/orders',
      title: `${plural(w.orders.length, 'order', 'orders')} to approve`,
      note: 'Before the suppliers are messaged',
    });
  }
  if (w.requests.length) {
    out.push({
      key: 'requests',
      icon: NAV_ICON.requests,
      tone: 'wait',
      href: '/requests',
      title: `${plural(w.requests.length, 'request', 'requests')} to decide`,
      note: w.requests.map((r) => r.title).join(', '),
    });
  }
  if (w.costs.length) {
    out.push({
      key: 'costs',
      icon: NAV_ICON.costs,
      tone: 'wait',
      href: '/costs',
      title: `${plural(w.costs.length, 'cost', 'costs')} to approve`,
      note: w.costs.map((c) => c.what).join(', '),
      amount: sum(w.costs.map((c) => c.amount_kobo)),
    });
  }
  if (w.adjustments.length) {
    out.push({
      key: 'adjustments',
      icon: NAV_ICON.adjustments,
      tone: 'wait',
      href: '/adjustments',
      title: `${plural(w.adjustments.length, 'adjustment', 'adjustments')} to approve`,
      note: w.adjustments.map((a) => a.reason).join(', '),
    });
  }
  if (w.suppliers.length) {
    out.push({
      key: 'suppliers',
      icon: NAV_ICON.suppliers,
      tone: 'wait',
      href: '/suppliers',
      title: `${plural(w.suppliers.length, 'new supplier', 'new suppliers')} to approve`,
      note: w.suppliers.map((x) => x.name).join(', '),
    });
  }
  if (w.differences.length) {
    out.push({
      key: 'differences',
      icon: NAV_ICON.reconcile,
      tone: 'wait',
      href: '/reconcile',
      title: `${plural(w.differences.length, 'difference', 'differences')} to explain`,
      note: w.differences.map((d) => d.title).join(', '),
    });
  }
  return out;
}

/** What sits with the other manager, in a line, so nothing is out of sight. */
function elsewhereFor(w: Waiting, isOwner: boolean): string | null {
  const theirs = isOwner ? 'submitted' : 'escalated';
  const parts = [
    w.billsElsewhere.length ? plural(w.billsElsewhere.length, 'bill', 'bills') : '',
    w.allOrders.filter((o) => o.status === theirs).length
      ? plural(w.allOrders.filter((o) => o.status === theirs).length, 'order', 'orders')
      : '',
    w.allRequests.filter((r) => r.status === theirs).length
      ? plural(w.allRequests.filter((r) => r.status === theirs).length, 'request', 'requests')
      : '',
  ].filter(Boolean);
  return parts.length ? `With ${isOwner ? 'the GM' : 'the owner'}: ${parts.join(', ')}.` : null;
}

export default async function Today({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const v = await requireViewer((v) => has(v, 'gm', 'owner'));
  const who = { personId: v.person.id };
  const day = today();
  const policy = await activePolicy(v.outlet.id);
  const dates = await businessDates(who, v.outlet.id);
  const sp = await searchParams;
  const asked = sp.date;
  // Today opens on today; the day switcher, and the "Last night" tile, go back.
  const date = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : day;
  const isOwner = has(v, 'owner');

  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  // The top of the screen is about now: on today it shows what needs this person and how the day stands.
  const now = date === day;
  const [es, status, sealed, w, night, closing, lastNight, floorWaits, lockSet] = await Promise.all([
    entries(who, v.outlet.id, { date }),
    dayStatus(who, v.outlet.id, date),
    isOwner ? seal(who, v.outlet.id) : Promise.resolve(null),
    waiting(v.person.id, v.outlet.id, isOwner, true, has(v, 'owner', 'accountant')),
    dayNumbers(v.person.id, v.outlet.id, date),
    // The floor's day summary is read with the service key: only for those who see the close (it holds the day's takings).
    closeState(v.person.id, v.outlet.id, date, floorOn(v) && has(v, 'gm', 'owner', 'accountant')),
    now ? dayNumbers(v.person.id, v.outlet.id, yesterday) : Promise.resolve(null),
    now ? floorApprovals(v) : Promise.resolve([] as FloorApproval[]),
    dayLock(v.outlet.id),
  ]);
  const week = isOwner && now ? await weekGlance(v.person.id, v.outlet.id) : null;
  const closeDay = date;
  const tonight = night;
  const closeGates = closing.gates;
  const passing = closeGates.filter((g) => g.ok).length;
  const arrived = w.deliveries.filter((d) => d.status === 'received').length;
  const toCome = w.deliveries.filter((d) => d.status === 'expected').length;
  const needs = needsFor(
    w,
    isOwner,
    { yesterday, yesterdayOpen: now && dates.includes(yesterday) && !lastNight?.close },
    floorWaits,
  );
  // Supplier payments: due tomorrow or today (the sheet rises for these), or already late (the card keeps them in view).
  const due: DueRow[] = w.due.map((a) => ({
    ...a,
    dueLabel:
      a.when === 'overdue' ? `Overdue since ${longDate(a.dueDate)}` : a.when === 'today' ? 'Due today' : 'Due tomorrow',
  }));
  const dueSoon: DueSoon[] = w.due
    .filter((a): a is typeof a & { when: 'today' | 'tomorrow' } => a.when !== 'overdue')
    .map(({ documentId, supplier, invoiceNo, outstanding, when }) => ({
      documentId,
      supplier,
      invoiceNo,
      outstanding,
      when,
    }));
  const elsewhere = elsewhereFor(w, isOwner);
  const [names, sups] = await Promise.all([
    personNames(es.map((e) => e.posted_by)),
    select<{ id: string; name: string }>(who, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`),
  ]);
  const fig = dayFigures(es);
  const line = dayLine(status);

  const all = [...new Set([...dates, day, date])].sort().reverse();
  const option = (d: string) => ({ date: d, label: longDate(d), isToday: d === day });

  // The figure Today leads with, on the cover: the owner's week so far, else last night's net sales, once there is one.
  const lastNet = lastNight?.report
    ? reportNetSales({
        gross: lastNight.report.gross_kobo,
        discounts: lastNight.report.discounts_kobo,
        taxesAndService: lastNight.report.taxes_kobo,
        service: lastNight.report.service_charge_kobo,
      })
    : null;
  const lead: 'week' | 'night' | null = !now
    ? null
    : week?.any
      ? 'week'
      : lastNet !== null && lastNight?.close
        ? 'night'
        : null;
  const title =
    new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`)) +
    ', ' +
    new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
      new Date(`${date}T00:00:00Z`),
    );
  const dueTotal = sum(due.map((d) => d.outstanding));
  const late = due.filter((d) => d.when === 'overdue').length;

  // The strip of four: the day's leading figures, each opening the entries behind it. What isn't here is in "The day in figures".
  const cash = fig.cashDifference !== null ? cashNote(fig.cashDifference, policy) : null;
  const kpis: { key: string; label: string; short?: string; href?: string; value: ReactNode; note?: ReactNode }[] = [
    {
      key: 'sales',
      label: 'Net sales',
      href: fig.sales ? dayHref(date, 'sales') : undefined,
      value: fig.sales ? (
        <Money kobo={fig.sales.net} variant="stat" compact />
      ) : (
        <span className="text-muted-foreground">Not posted</span>
      ),
      note: fig.sales ? (
        'Provisional, before taxes and service charge'
      ) : now && lastNet !== null ? (
        <>
          Last night <Money kobo={lastNet} className="font-medium text-foreground" />
        </>
      ) : (
        'No sales day posted yet'
      ),
    },
    {
      key: 'purchases',
      label: 'Purchases received',
      short: 'Purchases',
      href: fig.purchases.count ? dayHref(date, 'purchase') : undefined,
      value: <Money kobo={fig.purchases.total} variant="stat" compact />,
      note: fig.purchases.count ? (
        <>
          {plural(fig.purchases.count, 'bill', 'bills')}. Credit <Money kobo={fig.purchases.credit} />, cash{' '}
          <Money kobo={fig.purchases.cash} />
        </>
      ) : (
        'No bills posted'
      ),
    },
    ...(fig.costs !== null
      ? [
          {
            key: 'costs',
            label: 'Costs paid',
            href: dayHref(date, 'cost'),
            value: <Money kobo={fig.costs} variant="stat" compact />,
            note: 'Owner and accountant only',
          },
        ]
      : []),
    ...(now
      ? [
          {
            key: 'due',
            label: 'Due to suppliers',
            short: 'To pay',
            href: '/payments',
            value: <Money kobo={dueTotal} variant="stat" compact />,
            note: due.length ? (
              <span className={late ? 'font-medium text-destructive' : 'font-medium text-warning'}>
                {late
                  ? `${plural(late, 'bill', 'bills')} overdue`
                  : `${plural(due.length, 'bill', 'bills')} due by tomorrow`}
              </span>
            ) : (
              'Nothing due by tomorrow'
            ),
          },
        ]
      : []),
    ...(fig.cashDifference !== null && cash
      ? [
          {
            key: 'cash',
            label: 'Cash difference',
            short: 'Cash diff',
            href: dayHref(date, 'cash_count'),
            value: <Money kobo={fig.cashDifference} variant="stat" compact />,
            note: (
              <Status tone={cash.tone} className="gap-1 [&_svg]:size-3.5">
                {cash.text}
              </Status>
            ),
          },
        ]
      : []),
    ...(now
      ? [
          {
            key: 'deliveries',
            label: 'Deliveries',
            href: '/orders',
            value: w.deliveries.length ? `${arrived} of ${w.deliveries.length} in` : 'None',
            note: w.missed.length ? (
              <span className="font-medium text-destructive">{w.missed.length} didn’t come</span>
            ) : w.deliveries.length ? (
              toCome ? (
                `${toCome} still to come`
              ) : (
                'All received'
              )
            ) : (
              'None expected today'
            ),
          },
        ]
      : []),
    {
      key: 'entries',
      label: 'Entries posted',
      short: 'Entries',
      value: String(es.length),
      note: es.length ? undefined : 'Nothing in the books yet',
    },
    ...(fig.sales
      ? [
          {
            key: 'discounts',
            label: 'Discounts',
            href: entriesHref({ account: '4900', from: date, to: date }),
            value: <Money kobo={fig.sales.discounts} variant="stat" compact />,
          },
        ]
      : []),
  ].slice(0, 4);
  const inStrip = new Set(kpis.map((k) => k.key));

  // Every other figure of the day, as rows: what it is, a line about it, the amount.
  const rows: { key: string; label: string; href?: string; note?: ReactNode; value: ReactNode }[] = [
    ...(fig.sales
      ? [
          {
            key: 'card',
            label: 'Card sales',
            href: entriesHref({ account: '1010', from: date, to: date }),
            note: 'Waiting for the card settlement',
            value: <Money kobo={fig.sales.card} />,
          },
        ]
      : []),
    ...(fig.sales?.upi
      ? [
          {
            key: 'upi',
            label: 'UPI sales',
            href: entriesHref({ account: '1015', from: date, to: date }),
            note: 'Waiting for the UPI settlement',
            value: <Money kobo={fig.sales.upi} />,
          },
        ]
      : []),
    ...(fig.sales?.service
      ? [
          {
            key: 'service',
            label: 'Service charge',
            note: 'On top of net sales',
            value: <Money kobo={fig.sales.service} />,
          },
        ]
      : []),
    ...(fig.sales && !inStrip.has('discounts')
      ? [
          {
            key: 'discounts',
            label: 'Discounts',
            href: entriesHref({ account: '4900', from: date, to: date }),
            value: <Money kobo={fig.sales.discounts} />,
          },
        ]
      : []),
    ...(fig.cashDifference !== null && cash && !inStrip.has('cash')
      ? [
          {
            key: 'cash',
            label: 'Cash difference',
            href: dayHref(date, 'cash_count'),
            note: (
              <Status tone={cash.tone} className="gap-1 [&_svg]:size-3.5">
                {cash.text}
              </Status>
            ),
            value: <Money kobo={fig.cashDifference} />,
          },
        ]
      : []),
    ...(isOwner && fig.purchaseToSalesBp !== null
      ? [
          {
            key: 'p2s',
            label: 'Purchase-to-sales',
            note: 'Only the owner sees this. An indicator, not food cost',
            value: `${(fig.purchaseToSalesBp / 100).toFixed(1)}%`,
          },
        ]
      : []),
  ];
  // A phone's shortcuts: what isn't already a tab at the foot.
  const quick: QuickAction[] = [
    ...(now && !v.readOnly
      ? [{ key: 'record', href: '/record', icon: NAV_ICON.record, label: 'Record', primary: true }]
      : []),
    {
      key: 'close',
      href: `/close?date=${date}`,
      icon: NAV_ICON.close,
      label: tonight.close ? 'The close' : !status.acceptsEntries ? 'Checks' : 'Close day',
    },
    ...(now ? [{ key: 'costs', href: '/costs', icon: NAV_ICON.costs, label: 'Costs' }] : []),
    ...(now
      ? [
          isOwner
            ? { key: 'insights', href: '/insights', icon: NAV_ICON.insights, label: 'Insights' }
            : { key: 'requests', href: '/requests', icon: NAV_ICON.requests, label: 'Requests' },
        ]
      : []),
  ];
  // A locked day takes no entries, so its close (which posts the day's sales) can't go through until the owner unlocks it.
  const locked = !status.acceptsEntries && status.state !== 'final';
  const closable = !tonight.close && !v.readOnly && (now || date === yesterday);
  const canClose = closable && status.acceptsEntries;
  const unlock = (cta: string, primary: boolean, className?: string) =>
    isOwner && !v.readOnly ? (
      <UnlockButton
        date={date}
        label={longDate(date)}
        relock={lockTimeLabel(lockSet.time)}
        cta={cta}
        primary={primary}
        className={className}
      />
    ) : null;

  return (
    <>
      {/* The head: which day this is and how it stands on the left; the day switcher and the day's two jobs on the right. */}
      <header data-wide="" className="mb-6 flex flex-col gap-4 md:mb-8 md:flex-row md:items-center md:gap-6">
        <div className="min-w-0 flex-1">
          {/* Which day is on screen, said once; when it isn't today, the way back is right here. */}
          {/* A phone: the day sits in the outlet bar at the top (it opens a calendar), so the heading here is only for screen readers. */}
          <h1 className="sr-only md:hidden">{title}</h1>
          <InOutletBar>
            <DayInBar basePath="/today" date={date} today={day} days={all.map(option)} />
          </InOutletBar>
          {/* A laptop: the date as the title, the arrows and calendar beside it. */}
          <div className="hidden grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 md:grid">
            {now ? (
              <p className="label-caps text-brand">Today</p>
            ) : (
              <Link href="/today" className="justify-self-start label-caps text-brand hover:underline">
                Back to today
              </Link>
            )}
            <DayNav
              basePath="/today"
              date={date}
              today={day}
              days={all.map(option)}
              className="col-start-2 row-start-2"
            />
            <h1 className="row-start-2 min-w-0 font-page text-[2.5rem] leading-[1.1]">{title}</h1>
          </div>
          <div className="flex items-center justify-between gap-3 md:mt-2">
            <p className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[line.tone]}`} />
              <span className="truncate">{line.text}</span>
            </p>
            {now ? null : (
              <Link href="/today" className="shrink-0 text-sm font-semibold text-brand md:hidden">
                Back to today
              </Link>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:shrink-0">
          {/* The day's actions follow its state: open, it closes; locked before its close, the owner unlocks it first
              (a close can't post to a locked day); closed, it can be seen, and locked or unlocked. Never Close on a locked day. */}
          {v.readOnly || status.state === 'final' ? null : locked ? (
            closable ? null : (
              unlock('Unlock', false)
            )
          ) : // A day that is over can be locked now: one already past, or today once it is closed.
          date < day || tonight.close?.closed_at ? (
            <LockButton date={date} label={longDate(date)} />
          ) : null}
          {now && !v.readOnly && status.acceptsEntries ? (
            <Button asChild variant="outline" size="sm" className="hidden h-10 px-4 md:inline-flex">
              <Link href="/record">Record a bill</Link>
            </Button>
          ) : null}
          {canClose ? (
            <Button asChild size="sm" className="hidden h-10 px-4 md:inline-flex">
              <Link href={`/close?date=${date}`}>Close the day</Link>
            </Button>
          ) : closable && locked ? (
            unlock('Unlock to close', true)
          ) : tonight.close ? (
            <Button asChild variant="outline" size="sm" className="hidden h-10 px-4 md:inline-flex">
              <Link href={`/close?date=${date}`}>See the close</Link>
            </Button>
          ) : null}
        </div>
      </header>
      {now ? <PaymentsDueSheet items={dueSoon} canPay={isOwner && !v.readOnly} day={day} /> : null}

      {/* A phone leads with one card and its shortcuts; wider screens set the same figures out as four cards. */}
      <SummaryCard className="mb-5 md:hidden" lead={kpis[0]!} rest={kpis.slice(1)} />
      <QuickActions className="mb-8 md:hidden" items={quick} />
      <div className="mb-8 hidden grid-cols-2 gap-3 md:grid lg:grid-cols-4 lg:gap-4">
        {kpis.map((k) => (
          <Kpi key={k.key} label={k.label} href={k.href} note={k.note}>
            {k.value}
          </Kpi>
        ))}
      </div>

      {/* A phone reads straight down: what waits, then the books. From a laptop up what waits comes first, on the
          left, and the books run down the right, in two columns of equal width, as far apart as the figures above. */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2 lg:gap-x-4">
        <aside className="grid min-w-0 gap-8 lg:col-start-1 lg:row-start-1">
          {now ? <NeedsYou items={needs} elsewhere={elsewhere} /> : null}
          {now ? <PaymentsDue items={due} /> : null}

          <Panel
            title={tonight.close ? 'The close' : 'Close the day'}
            aside={
              tonight.close ? (
                <StatusBadge tone="ok">{status.state === 'final' ? 'Final' : 'Closed'}</StatusBadge>
              ) : locked ? (
                <StatusBadge tone="quiet" icon={Lock}>
                  Locked
                </StatusBadge>
              ) : (
                `${passing} of ${closeGates.length}`
              )
            }
          >
            <CloseCard
              href={`/close?date=${closeDay}`}
              gates={closeGates}
              locked={locked}
              unlock={closable ? unlock('Unlock to close', false, 'w-full') : null}
              closed={
                tonight.close
                  ? {
                      clean: !!tonight.close.clean,
                      streak: tonight.cleanStreak,
                      note: tonight.report?.covers
                        ? `${tonight.report.covers} covers.`
                        : 'The report, the slip and the cash count are in.',
                    }
                  : null
              }
              footer={
                now && lastNight?.close && lastNet !== null ? (
                  <Link
                    href={`/today?date=${yesterday}`}
                    className="flex min-h-12 items-center gap-3 border-t px-5 py-3 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">Last night</span>
                      <span className="block truncate text-[0.8125rem] text-muted-foreground">
                        {lastNight.close.clean ? `Clean, ${lastNight.cleanStreak} in a row` : 'Cash difference'}
                        {lastNight.report?.covers ? `. ${lastNight.report.covers} covers` : ''}
                      </span>
                    </span>
                    <Money kobo={lastNet} className="shrink-0 font-semibold" />
                  </Link>
                ) : null
              }
            />
          </Panel>

          {lead === 'week' && week ? (
            <Panel
              title="Net sales this week"
              aside={
                <Link href="/insights" className="font-medium text-brand hover:underline">
                  Insights
                </Link>
              }
            >
              <div className="px-5 pt-2 pb-3">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Money kobo={week.thisWeek} variant="stat" compact />
                  {week.change.changeBp === null ? null : (
                    <span
                      className={`text-xs font-medium ${week.change.changeBp >= 0 ? 'text-success' : 'text-destructive'}`}
                    >
                      {week.change.changeBp >= 0 ? 'Up' : 'Down'} {(Math.abs(week.change.changeBp) / 100).toFixed(1)}%
                      on the same days last week
                    </span>
                  )}
                </div>
                <div className="mt-3">
                  <Sparkline rows={week.spark} />
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {week.through
                    ? `Before taxes and service charge, ${longDate(week.monday)} to ${longDate(week.through)}.`
                    : 'No sales in the books yet this week.'}
                </p>
              </div>
            </Panel>
          ) : null}
        </aside>

        <div className="grid min-w-0 gap-8 lg:col-start-2 lg:row-start-1">
          <Panel
            title={now ? 'Transactions today' : 'Transactions'}
            aside={es.length ? `${es.length} posted` : undefined}
          >
            {es.length ? (
              <EntryList bare stacked entries={es} names={names} suppliers={new Map(sups.map((s) => [s.id, s.name]))} />
            ) : (
              <EmptyState
                icon={CalendarDays}
                title="Nothing posted for this day"
                className="rounded-none border-0 shadow-none"
              >
                Bills, sales and the cash count show here as they are posted.
              </EmptyState>
            )}
          </Panel>

          {rows.length ? (
            <Panel title="The day in figures">
              <ul className="divide-y">
                {rows.map((r) => (
                  <li key={r.key}>
                    <Figure label={r.label} href={r.href} note={r.note}>
                      {r.value}
                    </Figure>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          {sealed && es.length ? (
            <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
              {sealed.brokenAt === null ? (
                <ShieldCheck aria-hidden className="size-3.5 shrink-0 text-success" strokeWidth={1.75} />
              ) : (
                <ShieldAlert aria-hidden className="size-3.5 shrink-0 text-destructive" strokeWidth={1.75} />
              )}
              <span className={sealed.brokenAt === null ? '' : 'font-medium text-destructive'}>
                {sealed.brokenAt === null ? 'Seal intact' : `Entry ${sealed.brokenAt} was changed after posting`}
              </span>
              <span className="truncate figures">{sealDigits(es[0]!.hash)}</span>
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
