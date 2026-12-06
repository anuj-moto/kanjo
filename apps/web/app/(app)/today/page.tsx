import Link from 'next/link';
import { BadgePercent, Banknote, CalendarCheck, CalendarDays, CalendarX, ChartLine, ChartPie, ChevronRight, CircleCheck, Clock, CreditCard, Lock, LockOpen, Moon, PackageX, ShieldAlert, ShieldCheck, Truck, Wallet, type LucideIcon } from 'lucide-react';
import { formatRupees, type Policy } from '@ki/core';
import { businessDates, dayFigures, dayStatus, entries, neighbours, personNames, seal, sealDigits, type DayStatus } from '@/server/books';
import { select } from '@/server/db';
import { closeState, dayNumbers } from '@/server/close';
import { floorApprovals, type FloorApproval } from '@/server/floor';
import { tableName } from '@/components/ki/floor/lines';
import { floorOn, has, requireViewer, today } from '@/server/session';
import { DaySwitcher } from '@/components/ki/day-switcher';
import { EntryList } from '@/components/ki/entries/entry-list';
import { clock, dayOf, longDate } from '@/components/ki/format';
import { Money } from '@/components/ki/money';
import { EmptyState, PageHeader, Section } from '@/components/ki/primitives';
import { HeroCard, StatCard } from '@/components/ki/stat-card';
import { UnlockButton } from './unlock';
import { Badge } from '@/components/ui/badge';
import { weekGlance } from '@/server/insights';
import { Sparkline } from '../insights/charts';
import { Status, StatusBadge, type Tone } from '@/components/ki/status';
import { GlanceTile, NeedsYou, PaymentsDue, type DueRow, type WaitItem } from '@/components/ki/needs-you';
import { PaymentsDueSheet, type DueSoon } from '@/components/ki/payments-due-sheet';
import { NAV_ICON } from '@/components/ki/shell/icons';
import { waiting, type Waiting } from '@/server/waiting';
import { activePolicy } from '@/server/policy';

function dayLine(s: DayStatus): { tone: Tone; icon: LucideIcon; text: string } {
  const lock = `${clock(s.lockAt)}, ${dayOf(s.lockAt)}`;
  if (s.unlockedUntil) return { tone: 'wait', icon: LockOpen, text: `Unlocked by the owner until ${clock(s.unlockedUntil)}` };
  if (s.state === 'final') return { tone: 'ok', icon: CircleCheck, text: 'Final: card settlement matched' };
  if (s.state === 'locked') return { tone: 'quiet', icon: Lock, text: `Locked since ${lock}` };
  if (s.state === 'shift_closed') return { tone: 'ok', icon: CircleCheck, text: `Shift closed. Late bills until ${lock}` };
  return { tone: 'wait', icon: Clock, text: `Open. Locks ${lock}` };
}

function cashNote(diff: number, policy: Policy): { tone: Tone; text: string } {
  const size = Math.abs(diff);
  if (size === 0) return { tone: 'ok', text: 'Matches the count' };
  if (size <= policy.cashTolerance) return { tone: 'ok', text: `Inside ±${formatRupees(policy.cashTolerance)}` };
  if (size <= policy.cashGmLimit) return { tone: 'wait', text: 'The GM explains it' };
  return { tone: 'stop', text: 'The owner decides' };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

/**
 * The day's decisions waiting on this person, most pressing first: a delivery that didn't come, yesterday left unclosed,
 * then what was sent up for a decision. Payments have their own card. Each row uses its screen's icon from the menu.
 */
function needsFor(w: Waiting, isOwner: boolean, o: { yesterday: string; yesterdayOpen: boolean }, floor: FloorApproval[] = []): WaitItem[] {
  const out: WaitItem[] = [];
  if (!isOwner && w.missed.length) {
    out.push({ key: 'missed', icon: PackageX, tone: 'stop', href: '/orders', title: `${plural(w.missed.length, 'delivery', 'deliveries')} didn’t come`,
      note: w.missed.map((d) => d.supplierName).join(', ') });
  }
  if (o.yesterdayOpen) {
    out.push({ key: 'close', icon: CalendarX, tone: 'stop', href: `/close?date=${o.yesterday}`, title: 'Yesterday isn’t closed',
      note: `${longDate(o.yesterday)}: report, slip and cash count to check` });
  }
  // A table can't pay while a void or a discount waits: each goes to the table's bill (the owner's are the discounts
  // over the limit, and everything at an outlet with no GM; a GM's, the voids and the discounts within it).
  for (const a of floor) {
    out.push({ key: a.key, icon: NAV_ICON.floor, tone: 'wait', href: `/floor/visit/${a.visitId}`,
      title: `${a.kind === 'void' ? 'Void' : 'Discount'} to approve at ${tableName(a.tableLabel)}`,
      note: `${a.kind === 'void' ? a.what : `Off ${a.what}`}, asked by ${a.by}: “${a.reason}”`,
      ...(a.amount_kobo !== null ? { amount: a.amount_kobo } : {}) });
  }
  if (w.bills.length) {
    out.push({ key: 'bills', icon: NAV_ICON.exceptions, tone: 'wait', href: '/exceptions', title: `${plural(w.bills.length, 'bill', 'bills')} to ${isOwner ? 'approve' : 'check'}`,
      note: 'Not in the books yet', amount: sum(w.bills.map((x) => x.documents.amount_kobo ?? 0)) });
  }
  if (w.orders.length) {
    out.push({ key: 'orders', icon: NAV_ICON.orders, tone: 'wait', href: '/orders', title: `${plural(w.orders.length, 'order', 'orders')} to approve`,
      note: 'Before the suppliers are messaged' });
  }
  if (w.requests.length) {
    out.push({ key: 'requests', icon: NAV_ICON.requests, tone: 'wait', href: '/requests', title: `${plural(w.requests.length, 'request', 'requests')} to decide`,
      note: w.requests.map((r) => r.title).join(', ') });
  }
  if (w.costs.length) {
    out.push({ key: 'costs', icon: NAV_ICON.costs, tone: 'wait', href: '/costs', title: `${plural(w.costs.length, 'cost', 'costs')} to approve`,
      note: w.costs.map((c) => c.what).join(', '), amount: sum(w.costs.map((c) => c.amount_kobo)) });
  }
  if (w.adjustments.length) {
    out.push({ key: 'adjustments', icon: NAV_ICON.adjustments, tone: 'wait', href: '/adjustments', title: `${plural(w.adjustments.length, 'adjustment', 'adjustments')} to approve`,
      note: w.adjustments.map((a) => a.reason).join(', ') });
  }
  if (w.suppliers.length) {
    out.push({ key: 'suppliers', icon: NAV_ICON.suppliers, tone: 'wait', href: '/suppliers', title: `${plural(w.suppliers.length, 'new supplier', 'new suppliers')} to approve`,
      note: w.suppliers.map((x) => x.name).join(', ') });
  }
  if (w.differences.length) {
    out.push({ key: 'differences', icon: NAV_ICON.reconcile, tone: 'wait', href: '/reconcile', title: `${plural(w.differences.length, 'difference', 'differences')} to explain`,
      note: w.differences.map((d) => d.title).join(', ') });
  }
  return out;
}

/** What sits with the other manager, in a line, so nothing is out of sight. */
function elsewhereFor(w: Waiting, isOwner: boolean): string | null {
  const theirs = isOwner ? 'submitted' : 'escalated';
  const parts = [
    w.billsElsewhere.length ? plural(w.billsElsewhere.length, 'bill', 'bills') : '',
    w.allOrders.filter((o) => o.status === theirs).length ? plural(w.allOrders.filter((o) => o.status === theirs).length, 'order', 'orders') : '',
    w.allRequests.filter((r) => r.status === theirs).length ? plural(w.allRequests.filter((r) => r.status === theirs).length, 'request', 'requests') : '',
  ].filter(Boolean);
  return parts.length ? `With ${isOwner ? 'the GM' : 'the owner'}: ${parts.join(', ')}.` : null;
}

export default async function Today({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const v = await requireViewer((v) => has(v, 'gm', 'owner'));
  const who = { personId: v.person.id };
  const day = today();
  const policy = await activePolicy(v.outlet.id);
  const dates = await businessDates(who, v.outlet.id);
  const asked = (await searchParams).date;
  // Today opens on today; the day switcher, and the "Last night" tile, go back.
  const date = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : day;
  const isOwner = has(v, 'owner');

  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  // The top of the screen is about now: on today it shows what needs this person and how the day stands.
  const now = date === day;
  const [es, status, sealed, w, night, closing, lastNight, floorWaits] = await Promise.all([
    entries(who, v.outlet.id, { date }),
    dayStatus(who, v.outlet.id, date),
    isOwner ? seal(who, v.outlet.id) : Promise.resolve(null),
    waiting(v.person.id, v.outlet.id, isOwner, true, has(v, 'owner', 'accountant')),
    dayNumbers(v.person.id, v.outlet.id, date),
    // The floor's day summary is read with the service key: only for those who see the close (it holds the day's takings).
    closeState(v.person.id, v.outlet.id, date, floorOn(v) && has(v, 'gm', 'owner', 'accountant')),
    now ? dayNumbers(v.person.id, v.outlet.id, yesterday) : Promise.resolve(null),
    now ? floorApprovals(v) : Promise.resolve([] as FloorApproval[]),
  ]);
  const week = isOwner && now ? await weekGlance(v.person.id, v.outlet.id) : null;
  const closeDay = date;
  const tonight = night;
  const closeGates = closing.gates;
  const passing = closeGates.filter((g) => g.ok).length;
  const arrived = w.deliveries.filter((d) => d.status === 'received').length;
  const toCome = w.deliveries.filter((d) => d.status === 'expected').length;
  const needs = needsFor(w, isOwner, { yesterday, yesterdayOpen: now && dates.includes(yesterday) && !lastNight?.close }, floorWaits);
  // Supplier payments: due tomorrow or today (the sheet rises for these), or already late (the card keeps them in view).
  const due: DueRow[] = w.due.map((a) => ({ ...a, dueLabel: a.when === 'overdue' ? `Overdue since ${longDate(a.dueDate)}` : a.when === 'today' ? 'Due today' : 'Due tomorrow' }));
  const dueSoon: DueSoon[] = w.due.filter((a): a is typeof a & { when: 'today' | 'tomorrow' } => a.when !== 'overdue')
    .map(({ documentId, supplier, invoiceNo, outstanding, when }) => ({ documentId, supplier, invoiceNo, outstanding, when }));
  const elsewhere = elsewhereFor(w, isOwner);
  const [names, sups] = await Promise.all([
    personNames(es.map((e) => e.posted_by)),
    select<{ id: string; name: string }>(who, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`),
  ]);
  const fig = dayFigures(es);
  const line = dayLine(status);

  const all = [...new Set([...dates, day, date])].sort().reverse();
  const option = (d: string) => ({ date: d, label: longDate(d), isToday: d === day });
  const { prev, next } = neighbours(all, date);

  return (
    <>
      <PageHeader title={date === day ? 'Today' : 'Day summary'} subtitle={<StatusBadge tone={line.tone} icon={line.icon}>{line.text}</StatusBadge>}
        action={isOwner && !v.readOnly && status.state !== 'final' && !status.acceptsEntries ? <UnlockButton date={date} label={longDate(date)} /> : undefined} />
      {now ? <PaymentsDueSheet items={dueSoon} canPay={isOwner && !v.readOnly} day={day} /> : null}

      <Section title={now ? 'At a glance' : 'The day'} className="mt-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {now ? <PaymentsDue items={due} /> : null}
          {now ? <NeedsYou items={needs} elsewhere={elsewhere} /> : null}
          {now ? (
            <GlanceTile href="/orders" icon={Truck} label="Deliveries" value={w.deliveries.length ? `${arrived} of ${w.deliveries.length} in` : 'None'}
              tone={w.missed.length ? 'stop' : undefined}
              note={w.missed.length ? `${w.missed.length} didn’t come` : w.deliveries.length ? (toCome ? `${toCome} still to come` : 'All received') : 'None expected today'} />
          ) : null}
          {tonight.close ? (
            <GlanceTile href={`/close?date=${closeDay}`} icon={Lock} label={now ? 'Tonight' : 'The close'} value={tonight.close.settled_at ? 'Final' : 'Closed'}
              tone={tonight.close.clean ? 'ok' : 'wait'}
              note={`${tonight.close.clean ? `Clean, ${tonight.cleanStreak} in a row` : 'Cash difference'}${tonight.report?.covers ? `. ${tonight.report.covers} covers` : ''}`} />
          ) : !v.readOnly && (now || date === yesterday) ? (
            <GlanceTile href={`/close?date=${closeDay}`} icon={CalendarCheck} label="Close the day" value={`${passing} of ${closeGates.length}`}
              note={floorOn(v) ? 'checks pass. Tables, report, slip, cash' : 'checks pass. Report, slip, voids, cash'} />
          ) : (
            <GlanceTile href={`/close?date=${closeDay}`} icon={Clock} label="The close" value="Not closed" note={line.text} />
          )}
          {lastNight?.close && !tonight.close ? (
            <GlanceTile href={`/today?date=${yesterday}`} icon={Moon} label="Last night"
              value={lastNight.report ? <Money kobo={lastNight.report.gross_kobo - lastNight.report.discounts_kobo} /> : 'n/a'}
              tone={lastNight.close.clean ? 'ok' : 'wait'} note={lastNight.close.clean ? `Clean, ${lastNight.cleanStreak} in a row` : 'Cash difference'} />
          ) : null}
          {week?.any ? (
            <Link href="/insights" className="group col-span-2 block rounded-2xl border border-border/70 bg-card px-4 pt-3.5 pb-2 shadow-card transition-[background-color,transform] duration-150 hover:bg-accent/40 active:scale-[0.985] lg:col-span-3">
              <span className="flex items-center gap-2 text-[0.8125rem] font-medium text-muted-foreground">
                <ChartLine aria-hidden className="size-4 shrink-0" /><span className="flex-1">This week so far</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
              </span>
              <span className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <Money kobo={week.thisWeek} variant="stat" />
                {week.change.changeBp === null ? null : (
                  <span className={`text-sm font-medium ${week.change.changeBp >= 0 ? 'text-success' : 'text-destructive'}`}>
                    {week.change.changeBp >= 0 ? 'Up' : 'Down'} {(Math.abs(week.change.changeBp) / 100).toFixed(1)}% on the same days last week
                  </span>
                )}
              </span>
              <span className="block text-sm text-muted-foreground">
                {week.through ? `Net sales before taxes and service charge, ${longDate(week.monday)} to ${longDate(week.through)}.` : 'No sales in the books yet this week.'}
              </span>
              <Sparkline rows={week.spark} />
            </Link>
          ) : null}
        </div>
      </Section>

      <Section title="The books" className="mt-8">
        <DaySwitcher basePath="/today" current={option(date)} prev={prev ? option(prev) : null} next={next ? option(next) : null} days={all.map(option)} />
      </Section>

      {es.length === 0 ? (
        <div className="mt-6"><EmptyState icon={CalendarDays} title="Nothing posted for this day">Bills, sales and the cash count show here as they are posted.</EmptyState></div>
      ) : (
        <div className="mt-7 space-y-4">
          <HeroCard label="Net sales" badge={<Badge variant="secondary">Provisional</Badge>}
            foot={fig.sales ? 'From the posted sales day. Final once the card settlement matches.' : 'No sales day posted yet.'}>
            {fig.sales ? <Money kobo={fig.sales.net} variant="hero" plain /> : <span className="text-2xl font-semibold">Not posted yet</span>}
          </HeroCard>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <StatCard label="Purchases received" icon={Truck} className="col-span-2 lg:col-span-3"
              note={
                <span className="flex flex-wrap gap-x-4 gap-y-0.5">
                  <span>{fig.purchases.count} {fig.purchases.count === 1 ? 'bill' : 'bills'}</span>
                  <span>Credit <Money kobo={fig.purchases.credit} className="font-medium text-foreground" /></span>
                  <span>Cash <Money kobo={fig.purchases.cash} className="font-medium text-foreground" /></span>
                </span>
              }>
              <Money kobo={fig.purchases.total} variant="stat" />
            </StatCard>
            {fig.sales ? (
              <StatCard label="Card sales" icon={CreditCard} note="Waiting for the card settlement">
                <Money kobo={fig.sales.card} variant="stat" />
              </StatCard>
            ) : null}
            {fig.sales ? (
              <StatCard label="Discounts" icon={BadgePercent}>
                <Money kobo={fig.sales.discounts} variant="stat" />
              </StatCard>
            ) : null}
            {fig.cashDifference !== null ? (() => {
              const n = cashNote(fig.cashDifference, policy);
              return (
                <StatCard label="Cash difference" icon={Banknote} note={<Status tone={n.tone} className="text-[0.8125rem]">{n.text}</Status>}>
                  <Money kobo={fig.cashDifference} variant="stat" />
                </StatCard>
              );
            })() : null}
            {isOwner && fig.purchaseToSalesBp !== null ? (
              <StatCard label="Purchase-to-sales" icon={ChartPie} note="Only the owner sees this. An indicator, not food cost">
                <span className="figures text-[1.5rem] leading-8 font-semibold tracking-[-0.02em]">{(fig.purchaseToSalesBp / 100).toFixed(1)}%</span>
              </StatCard>
            ) : null}
            {fig.costs !== null ? (
              <StatCard label="Costs paid" icon={Wallet} className="col-span-2" note="Only the owner and the accountant see this">
                <Money kobo={fig.costs} variant="stat" />
              </StatCard>
            ) : null}
          </div>

          {sealed ? (
            <div className="flex items-center gap-3.5 rounded-xl border bg-card px-4 py-3.5">
              <span className={`grid size-10 shrink-0 place-items-center rounded-full ${sealed.brokenAt === null ? 'bg-success-soft text-success' : 'bg-danger-soft text-destructive'}`}>
                {sealed.brokenAt === null ? <ShieldCheck aria-hidden className="size-5" /> : <ShieldAlert aria-hidden className="size-5" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{sealed.brokenAt === null ? 'Seal intact' : `Entry ${sealed.brokenAt} was changed after posting`}</div>
                <div className="figures truncate text-sm tracking-wide text-muted-foreground">{sealDigits(es[0]!.hash)}</div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {es.length ? (
        <Section title={date === day ? 'Transactions today' : 'Transactions'} aside={`${es.length} posted, with who posted each`}>
          <EntryList entries={es} names={names} suppliers={new Map(sups.map((s) => [s.id, s.name]))} />
        </Section>
      ) : null}
    </>
  );
}
