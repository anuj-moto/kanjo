'use client';
import { useEffect, useState, useTransition, type KeyboardEvent, type ReactNode } from 'react';
import { AlarmClock, ChefHat, CircleCheck, Flame, Maximize, Minimize, Play, UtensilsCrossed } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { UNREACHABLE } from '@/lib/brand';
import type { StationBoard, StationDish, StationTicket } from '@/server/floor';
import { FloorAlerts, type AlertItem } from '@/components/kanjo/floor/alerts';
import { LineGroups } from '@/components/kanjo/floor/line-groups';
import { agoText, minutesBetween, plural, tableName } from '@/components/kanjo/floor/lines';
import { useFeed, useNow, type LiveConfig } from '@/components/kanjo/floor/use-feed';
import { useWakeLock } from '@/components/kanjo/floor/use-wake-lock';
import { EmptyNote } from '@/components/kanjo/primitives';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Notice } from '@/components/kanjo/notice';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { markDish, moveTicket } from './actions';

/** A ready ticket stays on the screen this long, so the cook sees it went, then drops off (or as soon as it's served). */
const READY_SHOWN_MS = 5 * 60_000;

/**
 * The Station: tabs per station, and its tickets as New, Preparing and Ready. Start begins the guest's countdown; a
 * ticket past its time turns red and says Late; Ready tells the waiter. Full screen and kept awake for a wall tablet.
 */
export function StationScreen({
  initial,
  config,
  channels,
  initialStation,
}: {
  initial: StationBoard;
  config: LiveConfig;
  channels: string[];
  initialStation: string | null;
}) {
  const { data, refetch, connected } = useFeed('/station/feed', initial, config, channels);
  const now = useNow(10_000);
  const [stationId, setStationId] = useState(initialStation);
  const [full, setFull] = useState(false);
  const awake = useWakeLock();
  const [dishesOpen, setDishesOpen] = useState(false);
  const done = () => {
    void refetch();
  };

  const station = data.stations.find((s) => s.id === stationId) ?? data.stations[0] ?? null;
  const mine = data.tickets.filter((t) => t.stationId === station?.id);
  const fresh = mine.filter((t) => t.status === 'new');
  const preparing = mine.filter((t) => t.status === 'preparing');
  const ready = mine.filter(
    (t) => t.status === 'ready' && (!now || !t.ready_at || now - new Date(t.ready_at).getTime() < READY_SHOWN_MS),
  );

  const alerts: AlertItem[] = fresh.map((t) => ({
    key: `ticket:${t.id}`,
    text: `New ticket: ${tableName(t.tableLabel)}`,
  }));

  const choose = (id: string) => {
    setStationId(id);
    window.history.replaceState(null, '', `/station?station=${id}`);
  };
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = data.stations.findIndex((s) => s.id === station?.id);
    const next = data.stations[(i + (e.key === 'ArrowRight' ? 1 : data.stations.length - 1)) % data.stations.length];
    if (next) {
      choose(next.id);
      document.getElementById(`tab-${next.id}`)?.focus();
    }
  };

  // Full screen: the station covers the app's menus, and the browser goes full screen where it can (a tablet on the
  // wall). Leaving the browser's full screen (Esc) leaves it too.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFull = () => {
    if (full) {
      setFull(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    } else {
      setFull(true);
      if (document.fullscreenEnabled && !document.fullscreenElement)
        void document.documentElement.requestFullscreen().catch(() => {});
    }
  };

  return (
    <div
      data-wide
      className={cn(
        full &&
          'fixed inset-0 z-[45] overflow-y-auto bg-background px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-8 lg:px-8',
      )}
    >
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-title text-2xl font-semibold">{station ? station.name : 'Station'}</h1>
          <p className="text-[0.9375rem] text-muted-foreground">
            {fresh.length ? plural(fresh.length, 'new ticket', 'new tickets') : 'No new tickets'}
            {connected ? '. Live' : ''}
            {awake ? '. Screen stays on' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FloorAlerts items={alerts} banner />
          <Button variant="outline" size="sm" onClick={() => setDishesOpen(true)}>
            <UtensilsCrossed aria-hidden />
            Sold out
          </Button>
          <Button variant="outline" size="sm" onClick={toggleFull} aria-pressed={full}>
            {full ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            {full ? 'Leave full screen' : 'Full screen'}
          </Button>
        </div>
      </header>

      {data.readOnly ? (
        <Notice tone="quiet" className="mb-4">
          You are viewing as someone else, so nothing can be changed.
        </Notice>
      ) : null}

      {data.stations.length > 1 ? (
        <div
          role="tablist"
          aria-label="Stations"
          onKeyDown={onTabKey}
          className="-mx-4 mb-5 flex [scrollbar-width:none] gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0"
        >
          {data.stations.map((s) => {
            const n = data.tickets.filter((t) => t.stationId === s.id && t.status === 'new').length;
            const on = s.id === station?.id;
            return (
              <button
                key={s.id}
                id={`tab-${s.id}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls="station-panel"
                tabIndex={on ? 0 : -1}
                onClick={() => choose(s.id)}
                className={cn(
                  'inline-flex h-12 shrink-0 items-center gap-2 rounded-md border px-5 text-base font-semibold whitespace-nowrap transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none',
                  on ? 'border-selected bg-selected text-selected-foreground' : 'border-border bg-card hover:bg-accent',
                )}
              >
                {s.name}
                {n ? (
                  <span
                    className="rounded-md bg-warning px-2 py-0.5 text-sm text-white figures"
                    aria-label={`${n} new`}
                  >
                    {n}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {!station ? (
        <EmptyNote icon={ChefHat}>No station is switched on. The GM or the owner sets them up under Menu.</EmptyNote>
      ) : (
        <div
          id="station-panel"
          role={data.stations.length > 1 ? 'tabpanel' : undefined}
          aria-labelledby={data.stations.length > 1 ? `tab-${station.id}` : undefined}
          className="grid gap-4 lg:grid-cols-3"
        >
          <Column title="New" count={fresh.length} live empty="Nothing new.">
            {fresh.map((t) => (
              <Ticket key={t.id} t={t} now={now} readOnly={data.readOnly} onDone={done} />
            ))}
          </Column>
          <Column title="Preparing" count={preparing.length} empty="Nothing on the go.">
            {preparing.map((t) => (
              <Ticket key={t.id} t={t} now={now} readOnly={data.readOnly} onDone={done} />
            ))}
          </Column>
          <Column title="Ready" count={ready.length} empty="Nothing waiting for a waiter.">
            {ready.map((t) => (
              <Ticket key={t.id} t={t} now={now} readOnly={data.readOnly} onDone={done} />
            ))}
          </Column>
        </div>
      )}

      <DishesDialog
        open={dishesOpen}
        onOpenChange={setDishesOpen}
        dishes={data.dishes}
        stationId={station?.id ?? null}
        stationName={station?.name ?? null}
        readOnly={data.readOnly}
        onDone={done}
      />
    </div>
  );
}

function Column({
  title,
  count,
  live,
  empty,
  children,
}: {
  title: string;
  count: number;
  live?: boolean;
  empty: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0">
      <h2 className="mb-3 flex items-baseline justify-between px-0.5 text-lg font-bold tracking-[-0.015em]">
        {title}
        <span className="text-sm font-semibold text-muted-foreground figures">{count}</span>
      </h2>
      <div aria-live={live ? 'polite' : undefined} className="space-y-3">
        {count ? (
          children
        ) : (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-muted-foreground">{empty}</p>
        )}
      </div>
    </section>
  );
}

/** One order at this station. Start and Ready act on the whole ticket, with buttons big enough for a busy hand. */
function Ticket({
  t,
  now,
  readOnly,
  onDone,
}: {
  t: StationTicket;
  now: number | null;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [busy, start] = useTransition();
  const late = t.status === 'preparing' && !!t.due_at && !!now && now > new Date(t.due_at).getTime();
  const table = tableName(t.tableLabel);
  const move = (to: 'preparing' | 'ready') =>
    start(async () => {
      try {
        const r = await moveTicket(t.id, to);
        if (!r.ok) toast.error(r.message);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  let timing: ReactNode = <>Accepted {t.acceptedClock}</>;
  if (now) {
    if (t.status === 'new') timing = <>Accepted {agoText(minutesBetween(t.accepted_at, now))}</>;
    else if (t.status === 'preparing' && t.due_at) {
      const due = new Date(t.due_at).getTime();
      timing = late ? (
        <span className="inline-flex items-center gap-1.5 font-bold text-destructive">
          <AlarmClock aria-hidden className="size-5" />
          Late by {Math.max(1, Math.floor((now - due) / 60_000))} min
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5">
          <Flame aria-hidden className="size-4" />
          Due in {Math.max(1, Math.ceil((due - now) / 60_000))} min, at {t.dueClock}
        </span>
      );
    } else if (t.status === 'ready' && t.ready_at)
      timing = (
        <span className="inline-flex items-center gap-1.5 text-success">
          <CircleCheck aria-hidden className="size-4" />
          Ready {agoText(minutesBetween(t.ready_at, now))}
        </span>
      );
  }

  return (
    <article
      aria-label={`${table}${late ? ', late' : ''}`}
      className={cn(
        'rounded-2xl border-2 bg-card p-4',
        late
          ? 'border-destructive bg-danger-soft'
          : t.status === 'new'
            ? 'border-warning/50'
            : t.status === 'ready'
              ? 'border-success/40'
              : 'border-border',
      )}
    >
      <header className="mb-3 flex items-start justify-between gap-3">
        <h3 className="text-2xl font-bold tracking-[-0.02em]">{table}</h3>
        <p className="pt-1 text-right text-sm text-muted-foreground">{timing}</p>
      </header>
      <LineGroups groups={t.groups} large />
      {t.orderNote ? <p className="mt-3 rounded-xl bg-muted px-3 py-2">“{t.orderNote}”</p> : null}
      {t.status === 'new' ? (
        <Button
          className="mt-4 h-16 w-full rounded-2xl text-lg"
          disabled={busy || readOnly}
          onClick={() => move('preparing')}
        >
          {busy ? <Spinner aria-hidden /> : <Play aria-hidden className="size-6" />}Start
        </Button>
      ) : t.status === 'preparing' ? (
        <Button
          variant="forest"
          className="mt-4 h-16 w-full rounded-2xl text-lg"
          disabled={busy || readOnly}
          onClick={() => move('ready')}
        >
          {busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden className="size-6" />}Ready
        </Button>
      ) : null}
    </article>
  );
}

/** Out of a dish: mark it sold out here and it leaves the guests' menus at once; back on when it's in again. */
function DishesDialog({
  open,
  onOpenChange,
  dishes,
  stationId,
  stationName,
  readOnly,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dishes: StationDish[];
  stationId: string | null;
  stationName: string | null;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const here = dishes.filter((d) => d.station_id === stationId);
  const rest = dishes.filter((d) => d.station_id !== stationId);
  const flip = (d: StationDish, available: boolean) =>
    start(async () => {
      setBusy(d.id);
      try {
        const r = await markDish(d.id, available);
        if (!r.ok) toast.error(r.message);
        else toast.success(available ? `${d.name} is back on the menu` : `${d.name} is sold out`);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      } finally {
        setBusy(null);
      }
    });
  const list = (items: StationDish[]) => (
    <ul className="divide-y rounded-2xl bg-card">
      {items.map((d) => (
        <li key={d.id}>
          <label className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2">
            <span className="min-w-0 flex-1">
              <span className={cn('block font-medium', !d.available && 'text-muted-foreground')}>{d.name}</span>
              <span
                className={cn(
                  'block text-sm',
                  d.available ? 'text-muted-foreground' : 'font-semibold text-destructive',
                )}
              >
                {d.available ? 'Available' : 'Sold out'}
              </span>
            </span>
            {busy === d.id ? <Spinner aria-label="Saving" className="size-5 text-muted-foreground" /> : null}
            <Switch
              checked={d.available}
              disabled={readOnly || busy === d.id}
              onCheckedChange={(on) => flip(d, on)}
              aria-label={`${d.name}: available`}
            />
          </label>
        </li>
      ))}
    </ul>
  );
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[90dvh]">
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Sold out</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Switch a dish off when you run out: guests stop seeing it at once. Switch it on when it’s back.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-5 pb-6">
            {here.length ? (
              <div>
                <h3 className="mb-2 font-semibold">{stationName}</h3>
                {list(here)}
              </div>
            ) : null}
            {rest.length ? (
              <div>
                <h3 className="mb-2 font-semibold">{here.length ? 'Other dishes' : 'Dishes'}</h3>
                {list(rest)}
              </div>
            ) : null}
            {!dishes.length ? <p className="text-muted-foreground">The menu is empty.</p> : null}
          </ResponsiveDialogBody>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
