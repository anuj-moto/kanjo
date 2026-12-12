'use client';
import { useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Ban,
  BadgePercent,
  CircleCheck,
  Clock,
  HandPlatter,
  Lock,
  MoreHorizontal,
  Plus,
  Printer,
  ReceiptIndianRupee,
  RotateCcw,
  Undo2,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { LINE_STATUS_LABEL, PAYMENT_METHOD_LABEL, isLiveLine, type LineStatus } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import type { VisitDetail, VisitLine } from '@/server/floor';
import { FloorAlerts, type AlertItem } from '@/components/kanjo/floor/alerts';
import { groupLines, newKey, plural, tableName, type LineGroup } from '@/components/kanjo/floor/lines';
import { ReasonDialog } from '@/components/kanjo/floor/reason-dialog';
import { Stepper } from '@/components/kanjo/floor/stepper';
import { useFeed, type LiveConfig } from '@/components/kanjo/floor/use-feed';
import { Money } from '@/components/kanjo/money';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { Notice } from '@/components/kanjo/notice';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { cancelDishes, markServed, payBill, reopenPaidBill, voidDishes } from '../../actions';
import { ApprovalCard } from '../../approvals';
import { WaitingOrderCard } from '../../waiting-order';
import { DiscountDialog } from './discount-dialog';
import { PaySheet } from './pay-sheet';
import { ShowBill } from './show-bill';

const LINE_TONE: Record<LineStatus, Tone> = {
  waiting: 'wait',
  new: 'quiet',
  preparing: 'wait',
  ready: 'ok',
  served: 'quiet',
  cancelled: 'stop',
  voided: 'stop',
};
/** Kitchen order first, then what's done, then what came off the bill. */
const LINE_ORDER: Record<LineStatus, number> = {
  ready: 0,
  preparing: 1,
  new: 2,
  waiting: 3,
  served: 4,
  voided: 5,
  cancelled: 6,
};

type Acting =
  | { kind: 'cancel' | 'void'; group: LineGroup; ids: number[] }
  | { kind: 'discount'; line: { id: number; name: string } | null; max: number }
  | { kind: 'reopen' }
  | null;

/** A table's bill: its dishes and their status, serving, cancels, voids, discounts, the running bill, Show bill and Take payment. */
export function VisitView({
  initial,
  config,
  channels,
}: {
  initial: VisitDetail;
  config: LiveConfig;
  channels: string[];
}) {
  const router = useRouter();
  const { data: d, refetch } = useFeed(`/floor/feed?visit=${initial.visit.id}`, initial, config, channels);
  const [busy, start] = useTransition();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [acting, setActing] = useState<Acting>(null);
  const [count, setCount] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
  const [showing, setShowing] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payKey, setPayKey] = useState(0);
  // Closing with no payment sends the same retry key for the same bill, so a second tap doesn't close it twice.
  const closeKey = useRef<{ rev: number; key: string } | null>(null);
  const done = () => {
    void refetch();
  };

  const v = d.visit;
  const open = v.status === 'open';
  const table = tableName(v.tableLabel);
  const lineOf = useMemo(() => new Map(d.lines.map((l) => [l.id, l])), [d.lines]);
  const groups = useMemo(
    () =>
      groupLines(d.lines.filter((l) => l.status !== 'waiting')).sort(
        (a, b) => LINE_ORDER[a.status] - LINE_ORDER[b.status],
      ),
    [d.lines],
  );
  const ready = d.lines.filter((l) => l.status === 'ready').map((l) => l.id);
  const selected = ready.filter((id) => picked.has(id));
  const live = d.lines.filter((l) => isLiveLine(l.status));
  const pending = d.approvals.filter((a) => a.status === 'requested');
  // What the business's discount limit already holds on this bill: discounts approved or still waiting (as the database counts).
  const discountedKobo = d.approvals
    .filter((a) => a.kind === 'discount' && (a.status === 'approved' || a.status === 'requested'))
    .reduce((sum, a) => sum + (a.amount_kobo ?? 0), 0);

  // What payment needs (the database checks each again): no order waiting, nothing waiting for approval, every dish served.
  const blockers = [
    d.waitingOrders.length
      ? `${plural(d.waitingOrders.length, 'order is', 'orders are')} waiting: accept or decline first`
      : null,
    pending.length ? `${plural(pending.length, 'request is', 'requests are')} waiting for approval` : null,
    live.some((l) => l.status !== 'served')
      ? `${plural(live.filter((l) => l.status !== 'served').length, 'dish isn’t', 'dishes aren’t')} served yet`
      : null,
  ].filter((x): x is string => !!x);
  const empty = open && !live.length && (d.bill?.total_kobo ?? 0) === 0;
  // Dishes on the bill, but it comes to nothing (discounted to ₹0): settled with no payment, and it gets its bill number.
  const zeroBill = open && live.length > 0 && d.bill?.total_kobo === 0;

  const alerts = useMemo<AlertItem[]>(
    () => [
      ...d.waitingOrders.map((o) => ({ key: `order:${o.id}`, text: `New order at ${table}` })),
      ...d.lines
        .filter((l) => l.status === 'ready')
        .map((l) => ({ key: `ready:${l.id}`, text: `Food ready for ${table}` })),
    ],
    [d.waitingOrders, d.lines, table],
  );

  const serve = (ids: number[]) =>
    start(async () => {
      try {
        const r = await markServed(ids);
        if (!r.ok) toast.error(r.message);
        else {
          toast.success(`Served: ${plural(ids.length, 'dish', 'dishes')}`);
          setPicked(new Set());
        }
        done();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  const act = (reason: string) =>
    start(async () => {
      if (!acting) return;
      setProblem(null);
      try {
        if (acting.kind === 'cancel' || acting.kind === 'void') {
          const ids = acting.ids.slice(0, count);
          const r = acting.kind === 'cancel' ? await cancelDishes(ids, reason) : await voidDishes(ids, reason);
          if (!r.ok) {
            setProblem(r.message);
            done();
            return;
          }
          toast.success(
            acting.kind === 'cancel'
              ? `Cancelled: ${plural(r.done, 'dish', 'dishes')}`
              : 'approved' in r && r.approved
                ? `Voided: ${plural(r.done, 'dish', 'dishes')}`
                : 'Sent to the GM or the owner to approve',
          );
        } else if (acting.kind === 'reopen') {
          const r = await reopenPaidBill(v.id, reason);
          if (!r.ok) {
            setProblem(r.message);
            done();
            return;
          }
          toast.success('Bill reopened');
        }
        setActing(null);
        done();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  // No payment, at the rev this bill was read at. A table where nothing was ordered (or everything came off) closes with
  // no bill number and the board comes back; a ₹0 bill is settled, gets its number, and stays on screen to show.
  const closeUnpaid = () =>
    start(async () => {
      if (closeKey.current?.rev !== v.rev) closeKey.current = { rev: v.rev, key: newKey() };
      try {
        const r = await payBill(v.id, v.rev, [], closeKey.current.key);
        if (!r.ok) {
          toast.error(r.message);
          done();
          return;
        }
        if (empty) {
          toast.success(`${table} is free`);
          router.push('/floor');
          return;
        }
        toast.success(r.invoice_no ? `Bill ${r.invoice_no} settled. ${table} is free` : `${table} is free`);
        done();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  const status =
    v.status === 'paid'
      ? { tone: 'ok' as Tone, icon: CircleCheck, word: 'Paid' }
      : v.status === 'empty'
        ? { tone: 'quiet' as Tone, icon: Ban, word: 'Closed, nothing ordered' }
        : v.bill_asked_at
          ? { tone: 'info' as Tone, icon: ReceiptIndianRupee, word: 'Asked for the bill' }
          : { tone: 'wait' as Tone, icon: Clock, word: 'Open' };

  return (
    <div>
      <PageHeader
        wide
        back={{ href: '/floor', label: 'Floor' }}
        title={table}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={status.tone} icon={status.icon}>
              {status.word}
            </StatusBadge>
            <span>
              {v.covers ? `${plural(v.covers, 'guest', 'guests')}, opened` : 'Opened'} {v.openedClock}
              {v.invoice_no ? `. Bill ${v.invoice_no}` : ''}
              {v.paidWhen ? `, paid ${v.paidWhen}${v.paidBy ? ` by ${v.paidBy}` : ''}` : ''}
              {v.reopened_count ? `. Reopened ${plural(v.reopened_count, 'time', 'times')}` : ''}
            </span>
          </span>
        }
        action={
          open && !d.readOnly ? (
            <Button asChild variant="outline">
              <Link href={`/floor/take?table=${v.tableId}`}>
                <Plus aria-hidden />
                Take an order
              </Link>
            </Button>
          ) : undefined
        }
      />

      {open ? <FloorAlerts items={alerts} className="-mt-3 mb-6" /> : null}
      {d.readOnly ? (
        <Notice tone="quiet" className="mb-6">
          You are viewing as someone else, so nothing can be changed.
        </Notice>
      ) : null}

      {d.waitingOrders.length ? (
        <Section title="Waiting for a waiter" aside={`${d.waitingOrders.length}`}>
          <div aria-live="polite" className="grid gap-3 sm:grid-cols-2">
            {d.waitingOrders.map((o) => (
              <WaitingOrderCard key={o.id} order={o} readOnly={d.readOnly} onDone={done} />
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Dishes" aside={live.length ? plural(live.length, 'dish', 'dishes') : undefined}>
        {groups.length ? (
          <ListCard>
            <ul aria-live="polite" className="divide-y">
              {groups.map((g) => (
                <DishRow
                  key={g.key}
                  g={g}
                  lines={g.ids.map((id) => lineOf.get(id)!).filter(Boolean)}
                  open={open}
                  readOnly={d.readOnly}
                  picked={g.ids.every((id) => picked.has(id))}
                  onPick={(on) =>
                    setPicked((s) => {
                      const n = new Set(s);
                      for (const id of g.ids) {
                        if (on) n.add(id);
                        else n.delete(id);
                      }
                      return n;
                    })
                  }
                  onAct={(kind, ids) => {
                    setProblem(null);
                    setCount(1);
                    setActing({ kind, group: g, ids });
                  }}
                  onDiscount={(line) => {
                    setProblem(null);
                    setActing({ kind: 'discount', line: { id: line.id, name: line.name }, max: line.price_kobo });
                  }}
                />
              ))}
            </ul>
          </ListCard>
        ) : (
          <p className="rounded-2xl bg-card px-4 py-4 text-muted-foreground">Nothing ordered yet.</p>
        )}
        {open && ready.length ? (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <Button size="lg" className="flex-1" disabled={busy || d.readOnly} onClick={() => serve(ready)}>
              {busy ? <Spinner aria-hidden /> : <HandPlatter aria-hidden />}Mark all ready served ({ready.length})
            </Button>
            {selected.length && selected.length < ready.length ? (
              <Button
                size="lg"
                variant="outline"
                className="flex-1"
                disabled={busy || d.readOnly}
                onClick={() => serve(selected)}
              >
                Mark {plural(selected.length, 'chosen dish', 'chosen dishes')} served
              </Button>
            ) : null}
          </div>
        ) : null}
      </Section>

      {pending.length ? (
        <Section title="Waiting for approval" aside={`${pending.length}`}>
          <div className="grid gap-3 sm:grid-cols-2">
            {pending.map((a) => (
              <ApprovalCard
                key={`${a.kind}${a.id}`}
                kind={a.kind}
                id={a.id}
                needsOwner={a.needsOwner}
                mine={a.mine}
                manager={d.manager}
                owner={d.owner}
                readOnly={d.readOnly}
                onDone={done}
                title={
                  a.kind === 'void' ? `Void: ${a.lineName ?? 'a dish'}` : `Discount: ${a.lineName ?? 'the whole bill'}`
                }
              >
                {a.amount_kobo ? (
                  <p>
                    <Money kobo={a.amount_kobo} className="font-semibold text-foreground" /> off
                  </p>
                ) : null}
                <p>“{a.reason}”</p>
                <p>
                  Asked by {a.by}, {a.atClock}
                </p>
              </ApprovalCard>
            ))}
          </div>
        </Section>
      ) : null}

      {d.bill ? (
        <Section title={v.status === 'paid' ? 'The bill' : 'Running bill'}>
          <ListCard className="px-4">
            <Row label="Dishes">
              <Money kobo={d.bill.dishes_kobo} />
            </Row>
            {d.bill.discounts_kobo ? (
              <Row label="Discounts">
                −<Money kobo={d.bill.discounts_kobo} />
              </Row>
            ) : null}
            {d.bill.service_kobo ? (
              <Row label="Service charge">
                <Money kobo={d.bill.service_kobo} />
              </Row>
            ) : null}
            <Row label="CGST">
              <Money kobo={d.bill.cgst_kobo} />
            </Row>
            <Row label="SGST">
              <Money kobo={d.bill.sgst_kobo} />
            </Row>
            <Row total label="Total">
              <Money kobo={d.bill.total_kobo} variant="stat" />
            </Row>
            {d.bill.tips_kobo ? (
              <Row label="Tips">
                <Money kobo={d.bill.tips_kobo} />
              </Row>
            ) : null}
          </ListCard>
        </Section>
      ) : null}

      {d.payments.length ? (
        <Section title="Payments">
          <ListCard className="px-4">
            {d.payments.map((p) => (
              <Row
                key={p.id}
                label={
                  <span className={cn(p.reversed && 'text-muted-foreground line-through')}>
                    {PAYMENT_METHOD_LABEL[p.method]}
                  </span>
                }
                note={`${p.by}, ${p.atClock}${p.tip_kobo ? ', with a tip' : ''}${p.change_kobo ? ', change given' : ''}${p.reversed ? `. Reversed${p.reverseReason ? `: “${p.reverseReason}”` : ''}` : ''}`}
              >
                <Money kobo={p.amount_kobo} />
                {p.tip_kobo ? (
                  <span className="block text-sm text-muted-foreground">
                    + <Money kobo={p.tip_kobo} /> tip
                  </span>
                ) : null}
              </Row>
            ))}
          </ListCard>
        </Section>
      ) : null}

      {open ? (
        <Section title="Payment">
          {empty ? (
            <div className="space-y-3">
              <p className="text-muted-foreground">Nothing was ordered at this table. Close it to free the table.</p>
              <Button
                size="lg"
                variant="outline"
                className="w-full"
                disabled={busy || d.readOnly || d.waitingOrders.length > 0}
                onClick={closeUnpaid}
              >
                Close the table
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {blockers.length ? (
                <Notice tone="wait" title="Before payment">
                  <ul className="list-disc pl-5">
                    {blockers.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <Button size="lg" variant="outline" onClick={() => setShowing(true)} disabled={!d.bill}>
                  <ReceiptIndianRupee aria-hidden />
                  Show bill
                </Button>
                <PrintBill id={v.id} disabled={!d.bill || !live.length} />
                <Button
                  size="lg"
                  variant="outline"
                  className="col-span-2 lg:col-span-1"
                  disabled={d.readOnly || !d.bill || !live.length}
                  onClick={() => {
                    setProblem(null);
                    setActing({ kind: 'discount', line: null, max: d.bill?.dishes_kobo ?? 0 });
                  }}
                >
                  <BadgePercent aria-hidden />
                  Discount
                </Button>
                {zeroBill ? (
                  <ConfirmButton
                    size="lg"
                    className="col-span-2 lg:col-span-1"
                    disabled={busy || d.readOnly || blockers.length > 0}
                    title={`Settle the ₹0 bill: ${table}`}
                    description="The bill comes to ₹0, so no money is taken. It gets its bill number and the table is free."
                    confirm="Settle the ₹0 bill"
                    onConfirm={closeUnpaid}
                  >
                    {busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Settle the ₹0 bill
                  </ConfirmButton>
                ) : (
                  <Button
                    size="lg"
                    className="col-span-2 lg:col-span-1"
                    disabled={d.readOnly || blockers.length > 0 || !d.bill}
                    onClick={() => {
                      setPayKey((k) => k + 1);
                      setPaying(true);
                    }}
                  >
                    <Wallet aria-hidden />
                    Take payment
                  </Button>
                )}
              </div>
            </div>
          )}
        </Section>
      ) : d.bill || d.canReopen ? (
        // Under the bill and its payments: no heading of its own, so the page has one "The bill".
        <div className="mt-8">
          <div className="grid gap-2 sm:grid-cols-3">
            {d.bill ? (
              <Button size="lg" variant="outline" onClick={() => setShowing(true)}>
                <ReceiptIndianRupee aria-hidden />
                Show bill
              </Button>
            ) : null}
            {d.bill && v.status === 'paid' ? <PrintBill id={v.id} /> : null}
            {d.canReopen ? (
              <Button
                size="lg"
                variant="outline"
                disabled={d.readOnly}
                onClick={() => {
                  setProblem(null);
                  setActing({ kind: 'reopen' });
                }}
              >
                <RotateCcw aria-hidden />
                Reopen bill
              </Button>
            ) : null}
          </div>
          {v.status === 'paid' && d.manager && !d.canReopen ? (
            <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
              <Lock aria-hidden className="size-4" />
              The day’s cash is counted, so this bill can’t be reopened.
            </p>
          ) : null}
        </div>
      ) : null}

      <ShowBill open={showing} onOpenChange={setShowing} d={d} />
      <PaySheet
        key={payKey}
        open={paying}
        onOpenChange={setPaying}
        d={d}
        onStale={refetch}
        onPaid={() => {
          done();
        }}
      />

      <ReasonDialog
        open={acting?.kind === 'cancel' || acting?.kind === 'void'}
        onOpenChange={(o) => {
          if (!o) setActing(null);
        }}
        title={
          acting?.kind === 'cancel'
            ? `Cancel: ${acting.group.name}`
            : acting?.kind === 'void'
              ? `Void: ${acting.group.name}`
              : ''
        }
        description={
          acting?.kind === 'cancel'
            ? 'The kitchen hasn’t started it, so it comes off the bill now.'
            : d.manager
              ? 'The kitchen has started it. As a manager, your void applies at once.'
              : 'The kitchen has started it, so the GM or the owner approves the void.'
        }
        placeholder={
          acting?.kind === 'cancel' ? 'For example: the guest changed their mind' : 'For example: sent back, too salty'
        }
        confirm={acting?.kind === 'cancel' ? 'Cancel the dish' : 'Void the dish'}
        destructive
        busy={busy}
        problem={problem}
        onConfirm={act}
      >
        {(acting?.kind === 'cancel' || acting?.kind === 'void') && acting.ids.length > 1 ? (
          <div>
            <Label htmlFor="act-count" className="font-semibold">
              How many
            </Label>
            <Stepper
              id="act-count"
              label="How many"
              value={count}
              min={1}
              max={Math.min(20, acting.ids.length)}
              onChange={setCount}
              className="mt-2 flex"
            />
          </div>
        ) : null}
      </ReasonDialog>

      <ReasonDialog
        open={acting?.kind === 'reopen'}
        onOpenChange={(o) => {
          if (!o) setActing(null);
        }}
        title={`Reopen bill: ${table}`}
        description="Its payments are reversed and the table is open again. The bill keeps its number."
        placeholder="For example: paid by card, not cash"
        confirm="Reopen bill"
        destructive
        busy={busy}
        problem={problem}
        onConfirm={act}
      />

      {acting?.kind === 'discount' ? (
        <DiscountDialog
          open
          onOpenChange={(o) => {
            if (!o) setActing(null);
          }}
          visitId={v.id}
          line={acting.line}
          maxKobo={acting.max}
          limitKobo={d.header.discountLimitKobo}
          alreadyKobo={discountedKobo}
          manager={d.manager}
          owner={d.owner}
          onDone={done}
        />
      ) : null}
    </div>
  );
}

/** One group of identical dishes: how many, the status word, its amount, and what can be done with it. */
function DishRow({
  g,
  lines,
  open,
  readOnly,
  picked,
  onPick,
  onAct,
  onDiscount,
}: {
  g: LineGroup;
  lines: VisitLine[];
  open: boolean;
  readOnly: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onAct: (kind: 'cancel' | 'void', ids: number[]) => void;
  onDiscount: (line: VisitLine) => void;
}) {
  const gone = g.status === 'cancelled' || g.status === 'voided';
  const voidable = lines.filter((l) => !l.voidWaiting).map((l) => l.id);
  const waitingVoid = lines.length - voidable.length;
  const discountable = lines.find((l) => !l.discountWaiting);
  const canCancel = g.status === 'new';
  // A served dish can't be voided: it can only be discounted (where the business's limit applies).
  const canVoid = g.status === 'preparing' || g.status === 'ready';
  const actions = open && !readOnly && !gone;
  const label = `${g.ids.length} × ${g.name}`;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      {open && g.status === 'ready' ? (
        // A 44 px target around the box, without moving the row.
        <label className="-m-2.5 grid size-11 shrink-0 cursor-pointer place-items-center">
          <Checkbox
            aria-label={`Choose ${label} to mark served`}
            checked={picked}
            onCheckedChange={(c) => onPick(c === true)}
            disabled={readOnly}
            className="size-6"
          />
        </label>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className={cn('font-medium', gone && 'text-muted-foreground line-through')}>
          <span className="font-bold figures">{g.ids.length} ×</span> {g.name}
        </p>
        {g.note ? <p className="text-sm text-muted-foreground italic">“{g.note}”</p> : null}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <StatusBadge tone={LINE_TONE[g.status]}>{LINE_STATUS_LABEL[g.status]}</StatusBadge>
          {waitingVoid ? (
            <StatusBadge tone="wait" icon={Undo2}>
              Void waiting: {waitingVoid}
            </StatusBadge>
          ) : null}
        </div>
      </div>
      <span className={cn('shrink-0 text-right figures', gone && 'text-muted-foreground line-through')}>
        <Money kobo={g.ids.length * g.price_kobo} />
      </span>
      {actions && (canCancel || (canVoid && voidable.length) || discountable) ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More for ${label}`}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canCancel ? (
              <DropdownMenuItem variant="destructive" onSelect={() => onAct('cancel', g.ids)}>
                <Ban aria-hidden />
                Cancel
              </DropdownMenuItem>
            ) : null}
            {canVoid && voidable.length ? (
              <DropdownMenuItem variant="destructive" onSelect={() => onAct('void', voidable)}>
                <Undo2 aria-hidden />
                Void
              </DropdownMenuItem>
            ) : null}
            {discountable ? (
              <DropdownMenuItem onSelect={() => onDiscount(discountable)}>
                <BadgePercent aria-hidden />
                Discount
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

/** Opens the bill laid out for a receipt printer; printing it is the browser's. */
function PrintBill({ id, disabled }: { id: string; disabled?: boolean }) {
  if (disabled)
    return (
      <Button size="lg" variant="outline" disabled>
        <Printer aria-hidden />
        Print bill
      </Button>
    );
  return (
    <Button asChild size="lg" variant="outline">
      <Link href={`/floor/visit/${id}/print`}>
        <Printer aria-hidden />
        Print bill
      </Link>
    </Button>
  );
}
