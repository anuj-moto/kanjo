'use client';
import { useState, useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { CircleCheck, Plus, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import {
  ItemsEditor,
  blankItem,
  estimate,
  itemIssue,
  usedItems,
  type ItemRow,
} from '@/components/kanjo/orders/items-editor';
import { Money } from '@/components/kanjo/money';
import { StatusBadge } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { SendResult } from '@/server/orders';
import { placeOrders, splitOrder } from '../orders/actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/kanjo/combobox';

interface Group {
  id: number;
  supplierId: string;
  printed: string;
  rows: ItemRow[];
}
type Sent = Extract<SendResult, { kind: 'sent' }>['orders'];
let nextId = 1;
const newGroup = (patch: Partial<Group> = {}): Group => ({
  id: nextId++,
  supplierId: '',
  printed: '',
  rows: [blankItem()],
  ...patch,
});

const SENT_LABEL = {
  submitted: 'With the GM',
  escalated: 'With the owner',
  approved: 'Approved',
  rejected: 'Rejected',
} as const;

/** The chef's order: typed as a message and sorted by Claude when reading is on, or added supplier by supplier. */
export function Compose({
  suppliers,
  prices,
  days,
  readerOn,
  sendsTo,
  readOnly,
}: {
  suppliers: { id: string; name: string }[];
  prices: Record<string, Record<string, number>>;
  days: { date: string; label: string; sub: string }[];
  readerOn: boolean;
  sendsTo: 'gm' | 'owner' | 'self';
  readOnly: boolean;
}) {
  const [busy, start] = useTransition();
  const [forDate, setForDate] = useState(days[1]?.date ?? days[0]!.date);
  const [text, setText] = useState('');
  const [requestId, setRequestId] = useState<number | null>(null);
  const [groups, setGroups] = useState<Group[]>(() => [newGroup()]);
  const [note, setNote] = useState('');
  const [banner, setBanner] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);

  const guard = (work: () => Promise<void>) =>
    start(async () => {
      try {
        await work();
      } catch (e) {
        unstable_rethrow(e);
        toast.error(UNREACHABLE);
      }
    });
  const patch = (id: number, p: Partial<Group>) => setGroups((gs) => gs.map((g) => (g.id === id ? { ...g, ...p } : g)));

  const sort = () =>
    guard(async () => {
      setBanner(null);
      const r = await splitOrder(text);
      if (r.kind === 'split') {
        setRequestId(r.requestId);
        setGroups(
          r.groups.map((g) =>
            newGroup({
              supplierId: g.supplierId ?? '',
              printed: g.printed,
              rows: g.items.map((i) => ({ item: i.item, qty: i.qty, unclear: i.unclear })),
            }),
          ),
        );
        toast.success(
          `Sorted into ${r.groups.length} ${r.groups.length === 1 ? 'supplier' : 'suppliers'}. Check each one.`,
        );
      } else if (r.kind === 'failed') {
        setRequestId(r.requestId);
        setBanner(r.message);
      }
    });

  const filled = groups.filter((g) => usedItems(g.rows).length);
  const problem = !filled.length
    ? 'Add at least one item.'
    : filled.find((g) => !g.supplierId)
      ? 'Pick a supplier for every group.'
      : filled.some((g) => usedItems(g.rows).some((r) => itemIssue(r)))
        ? 'Fix the items marked in red.'
        : null;

  const send = () =>
    guard(async () => {
      setBanner(null);
      const r = await placeOrders({
        forDate,
        requestId,
        note,
        groups: groups.map((g) => ({
          supplierId: g.supplierId,
          items: usedItems(g.rows).map(({ item, qty }) => ({ item, qty })),
        })),
      });
      if (r.kind === 'sent') {
        setSent(r.orders);
        window.scrollTo({ top: 0 });
      } else setBanner(r.message);
    });
  const another = () => {
    setSent(null);
    setText('');
    setRequestId(null);
    setGroups([newGroup()]);
    setNote('');
    setBanner(null);
  };

  if (sent) {
    const where = sent.every((o) => o.status === 'approved')
      ? 'Approved, marked as your own order.'
      : sent.every((o) => o.status === 'escalated')
        ? 'The owner approves it before it goes to the supplier.'
        : 'The GM approves it before it goes to the supplier.';
    return (
      <div className="rounded-2xl bg-card p-5">
        <span className="grid size-12 place-items-center rounded-md bg-success-soft text-success">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h2 className="mt-3 font-title text-lg font-semibold">
          {sent.length === 1 ? 'Order sent' : `${sent.length} orders sent`}
        </h2>
        <p className="mt-1 text-muted-foreground">{where}</p>
        <ul className="mt-4 divide-y rounded-xl border">
          {sent.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <span className="block truncate font-medium">{o.supplierName}</span>
                <StatusBadge tone={o.status === 'approved' ? 'ok' : 'wait'} className="mt-1">
                  {SENT_LABEL[o.status]}
                </StatusBadge>
              </span>
              <span className="shrink-0 text-right font-semibold">
                {o.total ? <Money kobo={o.total} /> : 'No price yet'}
                {o.total && !o.complete ? (
                  <span className="block text-xs font-normal text-muted-foreground">plus new items</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        <Button size="lg" className="mt-5 w-full" onClick={another}>
          Place another order
        </Button>
      </div>
    );
  }

  const dayItem =
    'h-auto flex-1 flex-col items-start gap-0.5 rounded-2xl bg-card px-3 py-3 text-left hover:bg-muted/50 data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:ring-1 data-[state=on]:ring-primary';
  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-2 font-semibold">When should it arrive?</legend>
        <ToggleGroup
          type="single"
          spacing={2}
          value={forDate}
          onValueChange={(d) => {
            if (d) setForDate(d);
          }}
          className="flex w-full"
        >
          {days.map((d) => (
            <ToggleGroupItem key={d.date} value={d.date} className={dayItem}>
              <span className="text-base font-semibold">{d.label}</span>
              <span className="text-xs font-normal text-muted-foreground">{d.sub}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </fieldset>

      {readerOn ? (
        <div>
          <Label htmlFor="order-text" className="text-base font-semibold">
            What does the kitchen need?
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">
            Type it the way you&apos;d send it on WhatsApp. Claude sorts it by supplier; you check it before it goes.
          </p>
          <Textarea
            id="order-text"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Fresh Farm Vegetables: tomatoes 20 kg, onions 5 bags\nCoastal Seafood: prawns 8 kg'}
            className="mt-2"
          />
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="mt-2 w-full"
            disabled={busy || !text.trim() || readOnly}
            onClick={sort}
          >
            {busy ? <Spinner aria-hidden /> : <Sparkles aria-hidden />}Sort by supplier
          </Button>
        </div>
      ) : null}

      {banner ? <Notice tone="stop">{banner}</Notice> : null}

      <div className="space-y-3">
        {groups.map((g, gi) => {
          const name = suppliers.find((s) => s.id === g.supplierId)?.name ?? `Supplier ${gi + 1}`;
          const est = estimate(g.rows, prices[g.supplierId] ?? {});
          return (
            <div key={g.id} className="rounded-2xl bg-card p-5">
              <div className="flex items-center gap-2">
                <Combobox
                  aria-label={`Supplier ${gi + 1}`}
                  value={g.supplierId}
                  onValueChange={(supplierId) => patch(g.id, { supplierId })}
                  placeholder="Pick the supplier"
                  title="Supplier"
                  searchPlaceholder="Find a supplier"
                  emptyText="No supplier by that name."
                  options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
                  className={`h-12 min-w-0 flex-1 font-semibold ${!g.supplierId && usedItems(g.rows).length ? 'border-warning' : ''}`}
                />
                {groups.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${name}`}
                    className="shrink-0 text-destructive hover:bg-danger-soft"
                    onClick={() => setGroups((gs) => gs.filter((x) => x.id !== g.id))}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                ) : null}
              </div>
              {g.printed && !g.supplierId ? (
                <p className="mt-2 text-sm text-warning">
                  The message says &ldquo;{g.printed}&rdquo;. Pick who that is.
                </p>
              ) : null}
              <div className="mt-3">
                <ItemsEditor
                  rows={g.rows}
                  onRows={(rows) => patch(g.id, { rows })}
                  prices={prices[g.supplierId] ?? {}}
                  label={name}
                />
              </div>
              {usedItems(g.rows).length ? (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                  <span>
                    About <Money kobo={est.total} className="font-semibold" />
                  </span>
                  {est.unpriced ? (
                    <span className="text-muted-foreground">{est.unpriced} without a price</span>
                  ) : (
                    <span className="text-muted-foreground">At the last approved prices</span>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={() => setGroups((gs) => [...gs, newGroup()])}
        >
          <Plus aria-hidden />
          Add another supplier
        </Button>
      </div>

      <div>
        <Label htmlFor="order-note" className="font-semibold">
          {sendsTo === 'self' ? 'Note' : sendsTo === 'owner' ? 'Note for the owner' : 'Note for the GM'} (optional)
        </Label>
        <Textarea
          id="order-note"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="For example: big party on Saturday"
          className="mt-2"
        />
      </div>

      <div>
        <Button size="lg" className="w-full" disabled={busy || !!problem || readOnly} onClick={send}>
          {busy ? <Spinner aria-hidden /> : null}
          {sendsTo === 'self' ? 'Place the order' : sendsTo === 'owner' ? 'Send to the owner' : 'Send to the GM'}
        </Button>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {readOnly
            ? 'You are viewing as someone else, so ordering is switched off.'
            : problem && filled.length
              ? problem
              : sendsTo === 'self'
                ? 'Your own orders stand at once, marked as yours for the accountant.'
                : sendsTo === 'owner'
                  ? 'The owner approves your orders.'
                  : 'Nothing goes to a supplier until the GM approves it.'}
        </p>
      </div>
    </div>
  );
}
