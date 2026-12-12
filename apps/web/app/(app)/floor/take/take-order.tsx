'use client';
import { useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, MessageSquarePlus, Plus, Send } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { UNREACHABLE } from '@/lib/brand';
import type { Take, TakeTable } from '@/server/floor';
import { FloorAlerts } from '@/components/kanjo/floor/alerts';
import { floorAlertItems, newKey, plural, tableName } from '@/components/kanjo/floor/lines';
import { DietMark } from '@/components/kanjo/menu/diet-mark';
import { Stepper } from '@/components/kanjo/floor/stepper';
import { useFeed, type LiveConfig } from '@/components/kanjo/floor/use-feed';
import { Money } from '@/components/kanjo/money';
import { Notice } from '@/components/kanjo/notice';
import { EmptyNote, PageHeader, Section } from '@/components/kanjo/primitives';
import { StickyActions } from '@/components/kanjo/sticky-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { sendStaffOrder } from '../actions';

/** A dish picked for the order. Its name is kept so it can still be named (and taken off) if it leaves the menu. */
interface Pick {
  qty: number;
  note: string;
  noting: boolean;
  name: string;
}

function tableNote(t: TakeTable) {
  if (t.visit) return t.visit.covers ? `Open, ${plural(t.visit.covers, 'guest', 'guests')}` : 'Open';
  return t.waiting ? 'Order waiting' : 'Free';
}

export function TakeOrder({
  initial,
  config,
  channels,
  initialTable,
}: {
  initial: Take;
  config: LiveConfig;
  channels: string[];
  initialTable: string | null;
}) {
  const router = useRouter();
  const { data } = useFeed('/floor/feed?view=take', initial, config, channels);
  const [tableId, setTableId] = useState<string | null>(initialTable);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [covers, setCovers] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const sent = useRef<{ sig: string; key: string } | null>(null);
  // The floor's alerts follow the waiter here too (the same as on the Floor), in the same place on both steps, so the
  // sound stays as it was when the table changes.
  const alerts = useMemo(() => floorAlertItems(data.alerts), [data.alerts]);
  const bell = <FloorAlerts items={alerts} className="-mt-3 mb-6" />;

  const table = data.tables.find((t) => t.id === tableId) ?? null;
  const needsCovers = !!table && !table.visit;
  const guests = covers ?? table?.seats ?? 2;
  const dishOf = useMemo(() => new Map(data.dishes.map((d) => [d.id, d])), [data.dishes]);
  const chosen = Object.entries(picks).filter(([, p]) => p.qty > 0);
  const units = chosen.reduce((n, [, p]) => n + p.qty, 0);
  // Picked dishes that can't go now: sold out since, or switched off (gone from the menu altogether). Each is taken off here.
  const blocked = chosen.flatMap(([id, p]) => {
    const d = dishOf.get(id);
    return d?.available ? [] : [{ id, name: d?.name ?? p.name, why: d ? 'sold out' : 'off the menu' }];
  });
  const noteTooLong = chosen.some(([, p]) => p.note.trim().length > 120);

  const choose = (id: string | null) => {
    setTableId(id);
    setCovers(null);
    setProblem(null);
    window.history.replaceState(null, '', id ? `/floor/take?table=${id}` : '/floor/take');
  };
  const setPick = (id: string, change: Partial<Pick>) =>
    setPicks((all) => ({ ...all, [id]: { ...(all[id] ?? { qty: 0, note: '', noting: false, name: '' }), ...change } }));
  const takeOff = (id: string) =>
    setPicks((all) => {
      const next = { ...all };
      delete next[id];
      return next;
    });

  const send = () =>
    start(async () => {
      if (!table) return;
      setProblem(null);
      const lines = chosen.map(([dish_id, p]) => ({ dish_id, qty: p.qty, note: p.note.trim() || null }));
      const payload = { table: table.id, lines, covers: needsCovers ? guests : null, note: note.trim() };
      // The same order sent twice (a tap again after a slow answer) carries the same key, so it's saved once.
      const sig = JSON.stringify(payload);
      if (sent.current?.sig !== sig) sent.current = { sig, key: newKey() };
      try {
        const r = await sendStaffOrder({ ...payload, key: sent.current.key });
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(`Sent: ${tableName(table.label)}`);
        router.push(`/floor/visit/${r.visit_id}`);
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  if (!table) {
    return (
      <div>
        <PageHeader wide back={{ href: '/floor', label: 'Floor' }} title="Take an order" />
        {bell}
        {data.tables.length ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {data.tables.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => choose(t.id)}
                  className="flex min-h-24 w-full flex-col items-start justify-between rounded-2xl bg-card p-5 text-left transition-colors hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
                >
                  <span className="text-2xl font-bold tracking-[-0.02em]">{t.label}</span>
                  <span className="text-sm text-muted-foreground">{tableNote(t)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNote icon={Ban}>No tables yet. The GM or the owner adds them under Tables.</EmptyNote>
        )}
      </div>
    );
  }

  const shown = data.categories
    .map((c) => ({ ...c, dishes: data.dishes.filter((d) => d.category_id === c.id) }))
    .filter((c) => c.dishes.length);

  return (
    <div>
      <PageHeader
        wide
        back={{ href: '/floor', label: 'Floor' }}
        title={tableName(table.label)}
        subtitle={tableNote(table)}
        action={
          <Button variant="outline" onClick={() => choose(null)}>
            Change table
          </Button>
        }
      />
      {bell}

      {data.readOnly ? (
        <Notice tone="quiet" className="mb-6">
          You are viewing as someone else, so nothing can be sent.
        </Notice>
      ) : null}

      {needsCovers ? (
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card p-4">
          <div>
            <Label htmlFor="take-covers" className="text-base font-semibold">
              How many guests
            </Label>
            <p className="text-sm text-muted-foreground">This order opens the table’s bill.</p>
          </div>
          <Stepper id="take-covers" label="Guests" value={guests} onChange={setCovers} size="lg" />
        </div>
      ) : null}

      {shown.length > 1 ? (
        <nav
          aria-label="Menu sections"
          className="-mx-4 mb-6 [scrollbar-width:none] overflow-x-auto px-4 sm:mx-0 sm:px-0"
        >
          <div className="inline-flex min-w-max gap-2">
            {shown.map((c) => (
              <a
                key={c.id}
                href={`#cat-${c.id}`}
                className="inline-flex h-11 items-center rounded-md border bg-card px-4 text-[0.9375rem] font-semibold whitespace-nowrap hover:bg-accent"
              >
                {c.name}
              </a>
            ))}
          </div>
        </nav>
      ) : null}

      {shown.length ? (
        shown.map((c) => (
          <Section key={c.id} title={c.name} className="scroll-mt-24">
            <span id={`cat-${c.id}`} className="block scroll-mt-28" aria-hidden />
            <ul className="divide-y rounded-2xl bg-card">
              {c.dishes.map((d) => {
                const p = picks[d.id];
                const qty = p?.qty ?? 0;
                return (
                  <li key={d.id} className={cn('px-4 py-3', !d.available && !qty && 'opacity-60')}>
                    <div className="flex items-center gap-3">
                      <DietMark diet={d.diet} />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">{d.name}</p>
                        <p className="text-sm text-muted-foreground">
                          <Money kobo={d.price_kobo} />
                          {d.description ? <span className="line-clamp-1">{d.description}</span> : null}
                        </p>
                      </div>
                      {qty ? (
                        // Picked stays changeable even once sold out, so it can be brought down to nothing (never up).
                        <div className="flex shrink-0 items-center gap-3">
                          {!d.available ? (
                            <span className="text-sm font-semibold text-destructive">Sold out</span>
                          ) : null}
                          <Stepper
                            id={`qty-${d.id}`}
                            label={`${d.name}, how many`}
                            value={qty}
                            min={0}
                            max={d.available ? 20 : qty}
                            onChange={(n) => setPick(d.id, { qty: n })}
                          />
                        </div>
                      ) : !d.available ? (
                        <span className="shrink-0 text-sm font-semibold text-destructive">Sold out</span>
                      ) : (
                        <Button
                          variant="outline"
                          className="shrink-0"
                          disabled={data.readOnly}
                          onClick={() => setPick(d.id, { qty: 1, name: d.name })}
                          aria-label={`Add ${d.name}`}
                        >
                          <Plus aria-hidden />
                          Add
                        </Button>
                      )}
                    </div>
                    {qty ? (
                      p?.noting || p?.note ? (
                        <div className="mt-2">
                          <Label htmlFor={`note-${d.id}`} className="sr-only">
                            Note for the kitchen: {d.name}
                          </Label>
                          <Input
                            id={`note-${d.id}`}
                            maxLength={120}
                            value={p.note}
                            onChange={(e) => setPick(d.id, { note: e.target.value })}
                            placeholder="For example: less spicy, no onion"
                            autoFocus={p.noting && !p.note}
                          />
                        </div>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-1 -ml-2 text-muted-foreground"
                          onClick={() => setPick(d.id, { noting: true })}
                        >
                          <MessageSquarePlus aria-hidden />
                          Add a note
                        </Button>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Section>
        ))
      ) : (
        <EmptyNote icon={Ban}>The menu is empty. The GM or the owner adds dishes under Menu.</EmptyNote>
      )}

      <div className="mt-8">
        <Label htmlFor="take-note" className="font-semibold">
          Note on the order (optional)
        </Label>
        <Input
          id="take-note"
          className="mt-2"
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="For example: starters first"
        />
      </div>

      {blocked.length ? (
        <Notice
          tone="stop"
          className="mt-4"
          title={blocked.length === 1 ? 'Take this dish off to send' : 'Take these dishes off to send'}
        >
          <ul className="mt-1 space-y-2">
            {blocked.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3">
                <span>
                  {b.name}: {b.why} since you chose it.
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0 text-foreground"
                  onClick={() => takeOff(b.id)}
                  aria-label={`Take ${b.name} off the order`}
                >
                  Take off
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {problem ? (
        <Notice tone="stop" className="mt-4">
          {problem}
        </Notice>
      ) : null}

      <StickyActions>
        <Button
          size="lg"
          className="sm:min-w-56"
          disabled={busy || data.readOnly || !units || blocked.length > 0 || noteTooLong}
          onClick={send}
        >
          {busy ? <Spinner aria-hidden /> : <Send aria-hidden />}
          {units ? `Send ${plural(units, 'dish', 'dishes')}` : 'Send'}
        </Button>
      </StickyActions>
    </div>
  );
}
