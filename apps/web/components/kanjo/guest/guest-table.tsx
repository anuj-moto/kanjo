'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  BellRing,
  ChefHat,
  CircleCheck,
  CircleX,
  Clock,
  Minus,
  Plus,
  ReceiptText,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from 'cn';
import type { LineStatus } from '@kanjo/core';
import { Money } from '@/components/kanjo/money';
import { useLive } from '@/lib/use-live';
import type { GuestLine, GuestOrder, GuestView } from '@/server/guest';

// The guest's side of a table, on their own phone: the cart (dishes, how many, a note for each), sending it to the
// waiter, and then each order's progress, the bill so far and asking for it. The menu itself is rendered on the server
// and passed in as `children`; its Add buttons (DishControl) reach the cart through this component's context. The
// page refreshes through the feed whenever a live channel says something changed (or on a timer, as useLive decides),
// and re-renders the menu from the server when the outlet's menu changed.

type LiveConfig = Parameters<typeof useLive>[0];

/** A dish as the cart shows it: the menu's own name and price. The database prices the order itself. */
export interface CartDish {
  id: string;
  name: string;
  price_kobo: number;
}

// place_guest_order's limits: 20 of one dish, 40 in all, 30 different dishes.
const MAX_OF_ONE = 20;
const MAX_UNITS = 40;
const MAX_DISHES = 30;

const OFFLINE = 'Couldn’t reach the restaurant. Check your connection and try again.';
const BROKE = 'Something went wrong. Try again.';
const GONE = 'This table’s code isn’t working any more. Please ask your waiter.';

// Every control: a 44 px target and a focus ring that shows on the page whatever the restaurant's colour.
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground';
const SOLID = cn(
  'bg-[var(--g-brand)] font-bold text-[var(--g-on-brand)] transition-transform active:scale-[0.98] disabled:opacity-50',
  FOCUS,
);
const PLAIN = cn(
  'border border-input bg-card font-semibold text-foreground transition-transform active:scale-[0.98] disabled:opacity-50',
  FOCUS,
);

interface CartLine {
  qty: number;
  note: string;
}
type Cart = Record<string, CartLine>;

interface Shared {
  canOrder: boolean;
  qty: (id: string) => number;
  canAdd: (id: string) => boolean;
  add: (id: string) => void;
  less: (id: string) => void;
}
const GuestCart = createContext<Shared | null>(null);

type Sent = { ok: true; data: Record<string, unknown> } | { ok: false; error: string; retry: boolean };

/** Sends a guest action to the table's route handler. `retry` says the request may not have arrived (or failed midway). */
async function send(token: string, path: 'order' | 'bill', method: 'POST' | 'DELETE', body: unknown): Promise<Sent> {
  let res: Response;
  try {
    res = await fetch(`/t/${token}/${path}`, {
      method,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      // The page's own referrer policy is no-referrer, under which a browser sends `Origin: null` even to its own site.
      // This keeps the Origin the server checks, and sends no more than the site's origin as the referrer.
      referrerPolicy: 'strict-origin',
    });
  } catch {
    return { ok: false, error: OFFLINE, retry: true };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return { ok: true, data };
  return { ok: false, error: typeof data.error === 'string' ? data.error : BROKE, retry: res.status >= 500 };
}

/** A new idempotency key. A page on plain http (a phone on the local network) has no randomUUID: the same shape from random bytes. */
function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type Tone = 'wait' | 'ok' | 'busy' | 'ready' | 'done' | 'off';
const TONE: Record<Tone, { icon: LucideIcon; cls: string }> = {
  wait: { icon: Clock, cls: 'text-warning' },
  ok: { icon: CircleCheck, cls: 'text-success' },
  busy: { icon: ChefHat, cls: 'text-foreground' },
  ready: { icon: BellRing, cls: 'text-success' },
  done: { icon: CircleCheck, cls: 'text-muted-foreground' },
  off: { icon: CircleX, cls: 'text-muted-foreground' },
};

/** What a guest reads for one unit of a dish. `now` is null until the page is running, so the server and the phone agree. */
function lineLabel(l: GuestLine, now: number | null): { text: string; tone: Tone } {
  switch (l.status) {
    case 'waiting':
      return { text: 'Sent to your waiter', tone: 'wait' };
    case 'new':
      return { text: 'Accepted', tone: 'ok' };
    case 'preparing': {
      const due = l.due_at
        ? Date.parse(l.due_at)
        : l.started_at
          ? Date.parse(l.started_at) + l.prep_minutes * 60_000
          : NaN;
      if (now === null || !Number.isFinite(due)) return { text: 'Preparing', tone: 'busy' };
      const left = due - now;
      return left > 0
        ? { text: `Preparing · about ${Math.max(1, Math.ceil(left / 60_000))} min`, tone: 'busy' }
        : { text: 'Taking a little longer', tone: 'busy' };
    }
    case 'ready':
      return { text: 'Ready', tone: 'ready' };
    case 'served':
      return { text: 'Served', tone: 'done' };
    case 'cancelled':
      return { text: 'Cancelled', tone: 'off' };
    case 'voided':
      return { text: 'Removed', tone: 'off' };
  }
}

/** Identical units (same dish, note and progress) as one row: "2 × Paneer tikka". */
function grouped(lines: GuestLine[], now: number | null) {
  const out: { key: string; name: string; note: string | null; count: number; label: ReturnType<typeof lineLabel> }[] =
    [];
  for (const l of lines) {
    const label = lineLabel(l, now);
    const key = `${l.name}\n${l.note ?? ''}\n${label.text}`;
    const g = out.find((x) => x.key === key);
    if (g) g.count += 1;
    else out.push({ key, name: l.name, note: l.note, count: 1, label });
  }
  return out;
}

const listOf = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** What changed between two states of the page, in words a screen reader says politely. */
function changes(was: GuestView, now: GuestView): string {
  const said: string[] = [];
  const before = new Map(was.orders.map((o) => [o.id, o.status]));
  for (const o of now.orders) {
    const prev = before.get(o.id);
    if (!o.mine || !prev || prev === o.status) continue;
    if (o.status === 'accepted') said.push('Your waiter accepted your order.');
    if (o.status === 'declined') said.push('Your waiter couldn’t take your order.');
    if (o.status === 'cancelled') said.push('Your order was cancelled.');
  }
  const lineWas = new Map(was.orders.flatMap((o) => o.lines.map((l) => [l.id, l.status] as const)));
  const movedTo = (to: LineStatus) => [
    ...new Set(
      now.orders.flatMap((o) =>
        o.lines.filter((l) => l.status === to && lineWas.has(l.id) && lineWas.get(l.id) !== to).map((l) => l.name),
      ),
    ),
  ];
  const cooking = movedTo('preparing');
  const ready = movedTo('ready');
  if (cooking.length) said.push(`Being prepared: ${listOf(cooking)}.`);
  if (ready.length) said.push(`Ready: ${listOf(ready)}.`);
  if (!was.bill_asked && now.bill_asked) said.push('Your waiter is bringing the bill.');
  return said.join(' ');
}

export function GuestTable({
  token,
  initial,
  fresh,
  config,
  dishes,
  children,
}: {
  token: string;
  /** The page's state as the server rendered it. */
  initial: GuestView;
  /** The phone had no device cookie when the page was rendered: the first feed request gives it one. */
  fresh: boolean;
  config: LiveConfig;
  /** Every dish on the menu as rendered, for the cart. */
  dishes: CartDish[];
  /** The menu, rendered on the server. */
  children: ReactNode;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [rendered, setRendered] = useState(initial);
  if (rendered !== initial) {
    setRendered(initial);
    setView(initial);
  } // the server rendered the page again (a menu change)
  const [gone, setGone] = useState(false);
  const [cart, setCartState] = useState<Cart>({});
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null); // 'bill' or 'cancel:<order id>'
  const [actionError, setActionError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  // The table's bill was paid while this phone was joined to it: a closing line, until the guest orders again.
  const [closed, setClosed] = useState(false);
  // A dish in the cart sold out: told outside the order sheet too, for a few seconds.
  const [soldOut, setSoldOut] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: number | null } | null>(null); // the order just sent, until a feed brings it
  const [now, setNow] = useState<number | null>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const placeKey = useRef<string | null>(null); // kept across a failed send, so the retry is the same order

  // The same words twice in a row are still said: a no-break space makes them differ.
  const announce = useCallback((text: string) => setSaid((s) => (s === text ? `${text}\u00a0` : text)), []);

  // ------------------------------------------------ reading the table's state again
  const rev = useRef(initial.rev);
  useEffect(() => {
    rev.current = view.rev;
  }, [view.rev]);
  const busy = useRef(false);
  const queued = useRef<boolean | null>(null); // a read asked for while one runs; true: without the ETag

  const refetch = useCallback(
    async (whole = false): Promise<void> => {
      if (busy.current) {
        queued.current = whole || queued.current === true;
        return;
      }
      busy.current = true;
      try {
        const res = await fetch(`/t/${token}/feed`, {
          cache: 'no-store',
          referrerPolicy: 'strict-origin',
          headers: whole ? {} : { 'If-None-Match': `"${rev.current}"` },
        });
        if (res.status === 404) setGone(true);
        else if (res.ok) {
          const next = (await res.json()) as GuestView;
          rev.current = next.rev;
          setView(next);
          // The order just sent has arrived: from now on its own card tells its progress. (Without this, once the bill
          // is paid and guest_view stops listing it, "Sent to your waiter" would show for it again.)
          setSent((s) => (s && next.orders.some((o) => o.id === s.id) ? null : s));
        }
      } catch {
        // Offline for the moment: the next refresh tries again.
      } finally {
        busy.current = false;
        const again = queued.current;
        if (again !== null) {
          queued.current = null;
          void refetch(again);
        }
      }
    },
    [token],
  );

  useEffect(() => {
    if (fresh) void refetch(true);
  }, [fresh, refetch]);
  useLive(config, view.channels, () => {
    void refetch();
  });

  // The outlet's menu (or its name, colour or logo) changed: the server renders the page again; the cart stays.
  const refreshedFor = useRef(initial.menu_rev);
  useEffect(() => {
    if (view.menu_rev === initial.menu_rev || view.menu_rev === refreshedFor.current) return;
    refreshedFor.current = view.menu_rev;
    router.refresh();
  }, [view.menu_rev, initial.menu_rev, router]);

  // Status changes, said politely.
  const before = useRef(view);
  useEffect(() => {
    const was = before.current;
    before.current = view;
    if (was === view) return;
    const text = changes(was, view);
    if (text) announce(text);
    // The bill was paid (the visit closed): the orders leave the page, and a closing line says why (its own live region
    // reads it out). Joined again, or a new order waiting, and it goes.
    if (was.joined && !view.joined) setClosed(true);
    else if (view.joined || view.orders.some((o) => o.mine && o.status === 'waiting')) setClosed(false);
  }, [view, announce]);

  useEffect(() => {
    if (!soldOut) return;
    const t = setTimeout(() => setSoldOut(null), 8_000);
    return () => clearTimeout(t);
  }, [soldOut]);

  // The countdown: a minute-by-minute clock while anything is being prepared.
  const cooking = view.orders.some((o) => o.lines.some((l) => l.status === 'preparing'));
  useEffect(() => {
    setNow(Date.now());
    if (!cooking) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [cooking]);

  // ------------------------------------------------ the cart
  const byId = useMemo(() => new Map(dishes.map((d) => [d.id, d])), [dishes]);
  const setCart = useCallback((next: (c: Cart) => Cart) => {
    placeKey.current = null;
    setCartState(next);
  }, []);
  const lines = Object.entries(cart).filter(([id]) => byId.has(id));
  const units = lines.reduce((t, [, l]) => t + l.qty, 0);
  const total = lines.reduce((t, [id, l]) => t + byId.get(id)!.price_kobo * l.qty, 0);
  const canOrder = view.guest_ordering && !gone;
  const waiting = view.orders.some((o) => o.mine && o.status === 'waiting');

  // A dish that left the menu (sold out, switched off) leaves the cart too.
  useEffect(() => {
    if (Object.keys(cart).every((id) => byId.has(id))) return;
    setCart((c) => Object.fromEntries(Object.entries(c).filter(([id]) => byId.has(id))));
    const text = 'Some dishes are no longer available, so they were taken out of your order.';
    setPlaceError(text);
    setSoldOut(text);
    announce(text);
  }, [byId, cart, setCart, announce]);

  // Nothing left to send, or ordering here stopped (switched off, or the code no longer works): the order sheet closes.
  useEffect(() => {
    if (units === 0 || !canOrder) sheet.current?.close();
  }, [units, canOrder]);

  const shared = useMemo<Shared>(
    () => ({
      canOrder,
      qty: (id) => cart[id]?.qty ?? 0,
      canAdd: (id) => {
        const q = cart[id]?.qty ?? 0;
        return q < MAX_OF_ONE && units < MAX_UNITS && (q > 0 || Object.keys(cart).length < MAX_DISHES);
      },
      add: (id) =>
        setCart((c) => ({ ...c, [id]: { qty: Math.min(MAX_OF_ONE, (c[id]?.qty ?? 0) + 1), note: c[id]?.note ?? '' } })),
      less: (id) =>
        setCart((c) => {
          const line = c[id];
          if (!line) return c;
          if (line.qty > 1) return { ...c, [id]: { ...line, qty: line.qty - 1 } };
          const { [id]: _, ...rest } = c;
          return rest;
        }),
    }),
    [canOrder, cart, units, setCart],
  );

  const setNote = (id: string, note: string) => setCart((c) => (c[id] ? { ...c, [id]: { ...c[id], note } } : c));

  // ------------------------------------------------ actions
  async function place() {
    if (placing || lines.length === 0 || waiting) return;
    setPlacing(true);
    setPlaceError(null);
    placeKey.current ??= newKey();
    const out = await send(token, 'order', 'POST', {
      key: placeKey.current,
      lines: lines.map(([dish_id, l]) => ({ dish_id, qty: l.qty, note: l.note.trim() || null })),
    });
    setPlacing(false);
    if (!out.ok) {
      if (!out.retry) placeKey.current = null; // refused: nothing was saved under this key
      setPlaceError(out.error);
      return;
    }
    placeKey.current = null;
    setCartState({});
    setClosed(false);
    sheet.current?.close();
    setSent({ id: typeof out.data.order_id === 'number' ? out.data.order_id : null });
    announce('Sent to your waiter');
    void refetch(true);
  }

  // After sending, show the orders (where the new one appears) and put the focus there. Each press sets a new `sent`;
  // clearing it when the feed brings the order runs this again and does nothing.
  useEffect(() => {
    if (!sent) return;
    const heading = document.getElementById('orders-title');
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [sent]);

  async function act(what: string, path: 'order' | 'bill', method: 'POST' | 'DELETE', body: unknown) {
    if (acting) return;
    setActing(what);
    setActionError(null);
    const out = await send(token, path, method, body);
    setActing(null);
    if (!out.ok) {
      setActionError(out.error);
      return;
    }
    void refetch(true);
  }

  // ------------------------------------------------ the page
  const orders = [...view.orders].sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at) || b.id - a.id);
  const sentId = sent?.id ?? null;
  const justSent = sentId !== null && !view.orders.some((o) => o.id === sentId); // until the feed brings it

  return (
    <GuestCart.Provider value={shared}>
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>

      {gone ? (
        <Banner icon={CircleX}>{GONE}</Banner>
      ) : !view.guest_ordering ? (
        <Banner icon={BellRing}>Please ask your waiter to order</Banner>
      ) : null}
      <div role="status" aria-live="polite">
        {closed ? <Banner icon={CircleCheck}>Your bill is closed. Thank you!</Banner> : null}
      </div>

      {orders.length > 0 || justSent ? (
        <section id="orders" aria-labelledby="orders-title" className="mt-6 scroll-mt-4">
          <h2
            id="orders-title"
            tabIndex={-1}
            className={cn('rounded-md font-title text-[1.375rem] leading-tight font-medium', FOCUS)}
          >
            {view.joined ? 'Your table’s orders' : 'Your orders'}
          </h2>
          {justSent ? (
            <p className="mt-3 flex items-center gap-2 rounded-2xl bg-card p-5 font-semibold text-warning">
              <Clock aria-hidden className="size-4.5 shrink-0" />
              Sent to your waiter
            </p>
          ) : null}
          {actionError ? (
            <p role="alert" className="mt-3 rounded-xl bg-danger-soft p-3 text-sm font-medium text-destructive">
              {actionError}
            </p>
          ) : null}
          <ul className="mt-3 space-y-3">
            {orders.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                now={now}
                cancelling={acting === `cancel:${o.id}`}
                onCancel={() => act(`cancel:${o.id}`, 'order', 'DELETE', { order_id: o.id })}
              />
            ))}
          </ul>

          {view.joined ? (
            <div className="mt-3 rounded-2xl bg-card p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="font-semibold">Your bill so far</h3>
                {view.total_kobo !== null ? <Money kobo={view.total_kobo} className="text-lg font-bold" /> : null}
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">Including taxes and any service charge</p>
              {view.bill_asked ? (
                <p className="mt-3 flex items-center gap-2 font-semibold">
                  <ReceiptText aria-hidden className="size-4.5 shrink-0" />
                  Your waiter is bringing the bill
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => act('bill', 'bill', 'POST', {})}
                  disabled={acting !== null}
                  className={cn('mt-3 h-12 w-full rounded-md', PLAIN)}
                >
                  {acting === 'bill' ? 'Asking…' : 'Ask for the bill'}
                </button>
              )}
            </div>
          ) : null}

          {canOrder ? (
            <a href="#menu" className={cn('mt-3 inline-flex h-11 items-center rounded-md px-5', PLAIN)}>
              Order more
            </a>
          ) : null}
        </section>
      ) : null}

      {children}

      {canOrder && (units > 0 || soldOut) ? (
        <div className="fixed inset-x-0 bottom-0 z-30 bg-linear-to-t from-background via-background/90 to-transparent px-4 pt-6 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          {soldOut ? (
            <p className="mx-auto mb-2 w-full max-w-xl rounded-2xl bg-card px-4 py-3 text-sm font-semibold shadow-lg">
              {soldOut}
            </p>
          ) : null}
          {units > 0 ? (
            <button
              type="button"
              onClick={() => {
                setPlaceError(null);
                sheet.current?.showModal();
              }}
              className={cn(
                'mx-auto flex h-14 w-full max-w-xl items-center justify-between gap-3 rounded-2xl px-5 shadow-lg',
                SOLID,
              )}
            >
              <span>{units === 1 ? '1 item' : `${units} items`}</span>
              <span className="flex items-center gap-2">
                View order <Money kobo={total} />
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={sheet}
        aria-labelledby="cart-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) sheet.current?.close();
        }}
        className="fixed inset-x-0 top-auto bottom-0 m-0 mx-auto max-h-[88dvh] w-full max-w-xl rounded-t-3xl border-t bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50"
      >
        <div className="flex max-h-[88dvh] flex-col">
          <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
            <h2 id="cart-title" className="font-title text-[1.375rem] leading-tight font-medium">
              Your order
            </h2>
            <button
              type="button"
              onClick={() => sheet.current?.close()}
              aria-label="Close"
              className={cn('-mr-2 grid size-11 place-items-center rounded-full', FOCUS)}
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <ul className="flex-1 divide-y overflow-y-auto px-4">
            {lines.map(([id, l]) => {
              const dish = byId.get(id)!;
              return (
                <li key={id} className="py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold">{dish.name}</p>
                      <p className="text-sm text-muted-foreground">
                        <Money kobo={dish.price_kobo * l.qty} />
                      </p>
                    </div>
                    <Stepper
                      name={dish.name}
                      qty={l.qty}
                      more={shared.canAdd(id)}
                      onLess={() => shared.less(id)}
                      onMore={() => shared.add(id)}
                    />
                  </div>
                  <input
                    type="text"
                    value={l.note}
                    maxLength={120}
                    onChange={(e) => setNote(id, e.target.value)}
                    aria-label={`Note for ${dish.name}`}
                    placeholder="Add a note, like “less spicy”"
                    className={cn(
                      'mt-2 h-11 w-full rounded-xl border border-input bg-card px-3 text-base placeholder:text-muted-foreground',
                      FOCUS,
                    )}
                  />
                </li>
              );
            })}
          </ul>
          <div className="space-y-3 border-t px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
            {waiting ? (
              <p className="flex gap-2 text-sm font-medium text-warning">
                <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
                Your waiter hasn’t seen your last order yet. You can send this one once they have.
              </p>
            ) : null}
            {placeError ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm font-medium text-destructive">
                {placeError}
              </p>
            ) : null}
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-semibold">Total</span>
              <Money kobo={total} className="text-lg font-bold" />
            </div>
            <p className="text-sm text-muted-foreground">Taxes and any service charge are added to the bill.</p>
            <button
              type="button"
              onClick={place}
              disabled={placing || waiting || lines.length === 0}
              className={cn('h-13 w-full rounded-2xl text-base', SOLID)}
            >
              {placing ? 'Sending…' : 'Place order'}
            </button>
          </div>
        </div>
      </dialog>
    </GuestCart.Provider>
  );
}

function Banner({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="mt-6 flex items-start gap-2.5 rounded-2xl bg-card p-5 font-semibold">
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
      {children}
    </p>
  );
}

function OrderCard({
  order,
  now,
  cancelling,
  onCancel,
}: {
  order: GuestOrder;
  now: number | null;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const head =
    order.status === 'waiting'
      ? { icon: Clock, text: 'Sent to your waiter', cls: 'text-warning' }
      : order.status === 'declined'
        ? { icon: CircleX, text: 'Your waiter couldn’t take this order', cls: 'text-destructive' }
        : order.status === 'cancelled'
          ? { icon: CircleX, text: 'Cancelled', cls: 'text-muted-foreground' }
          : null;
  const over = order.status === 'declined' || order.status === 'cancelled';
  return (
    <li className="rounded-2xl bg-card p-5">
      {!order.mine ? (
        <p className="mb-2 text-xs font-medium text-muted-foreground">From another phone at your table</p>
      ) : null}
      {head ? (
        <p className={cn('flex items-center gap-2 font-semibold', head.cls)}>
          <head.icon aria-hidden className="size-4.5 shrink-0" />
          {head.text}
        </p>
      ) : null}
      {order.status === 'declined' && order.decline_reason ? (
        <p className="mt-1 text-sm">{order.decline_reason}</p>
      ) : null}
      <ul className={cn('space-y-2.5', head && 'mt-3', over && 'text-muted-foreground')}>
        {grouped(order.lines, now).map((g) => {
          const tone = TONE[g.label.tone];
          return (
            <li key={g.key} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <p className="font-medium">
                  <span className="figures">{g.count}</span> × {g.name}
                </p>
                {g.note ? <p className="text-sm text-muted-foreground">{g.note}</p> : null}
              </div>
              {order.status === 'accepted' ? (
                <span className={cn('inline-flex items-center gap-1.5 text-sm font-semibold', tone.cls)}>
                  <tone.icon aria-hidden className="size-4 shrink-0" />
                  {g.label.text}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {order.status === 'waiting' && order.mine ? (
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelling}
          className={cn('mt-3 h-11 rounded-full px-5', PLAIN)}
        >
          {cancelling ? 'Cancelling…' : 'Cancel order'}
        </button>
      ) : null}
    </li>
  );
}

function Stepper({
  name,
  qty,
  more,
  onLess,
  onMore,
  moreRef,
}: {
  name: string;
  qty: number;
  more: boolean;
  onLess: () => void;
  onMore: () => void;
  moreRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <div
      role="group"
      aria-label={name}
      className="inline-flex h-11 shrink-0 items-center rounded-full bg-[var(--g-brand)] text-[var(--g-on-brand)]"
    >
      <button
        type="button"
        onClick={onLess}
        aria-label={`One less ${name}`}
        className={cn('grid size-11 place-items-center rounded-full', FOCUS)}
      >
        <Minus aria-hidden className="size-4.5" />
      </button>
      <span aria-live="polite" className="min-w-6 text-center font-bold figures">
        {qty}
        <span className="sr-only"> in your order</span>
      </span>
      <button
        ref={moreRef}
        type="button"
        onClick={onMore}
        disabled={!more}
        aria-label={`One more ${name}`}
        className={cn('grid size-11 place-items-center rounded-md disabled:opacity-45', FOCUS)}
      >
        <Plus aria-hidden className="size-4.5" />
      </button>
    </div>
  );
}

/**
 * A dish's Add button on the menu, then its count with one less / one more. Nothing when the guest can't order here.
 * The focus follows the switch between the two, so a keyboard or screen reader doesn't lose its place.
 */
export function DishControl({ id, name }: { id: string; name: string }) {
  const c = useContext(GuestCart);
  const addRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const follow = useRef<'add' | 'more' | null>(null);
  const qty = c?.qty(id) ?? 0;
  useEffect(() => {
    if (follow.current === 'add' && qty === 0) addRef.current?.focus();
    if (follow.current === 'more' && qty > 0) moreRef.current?.focus();
    follow.current = null;
  }, [qty]);
  if (!c?.canOrder) return null;

  if (qty === 0) {
    return (
      <button
        ref={addRef}
        type="button"
        aria-label={`Add ${name}`}
        disabled={!c.canAdd(id)}
        onClick={() => {
          follow.current = 'more';
          c.add(id);
        }}
        className={cn(
          'h-11 min-w-24 shrink-0 rounded-full border-[1.5px] border-[var(--g-brand)] bg-card px-5 font-semibold text-foreground transition-transform active:scale-[0.98] disabled:opacity-45',
          FOCUS,
        )}
      >
        Add
      </button>
    );
  }
  return (
    <Stepper
      name={name}
      qty={qty}
      more={c.canAdd(id)}
      moreRef={moreRef}
      onLess={() => {
        if (qty === 1) follow.current = 'add';
        c.less(id);
      }}
      onMore={() => c.add(id)}
    />
  );
}
