'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Lock, Pencil, Repeat, Send, Truck, X } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { ItemsEditor, estimate, itemIssue, usedItems, type ItemRow } from '@/components/kanjo/orders/items-editor';
import { Money } from '@/components/kanjo/money';
import { Button } from '@/components/ui/button';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { ActResult, Decision } from '@/server/orders';
import { decideOrder, repeatOrder, sentToSupplier } from '../actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/kanjo/date-field';

const COPY: Record<Decision, { title: string; button: string; done: string; hint: string; placeholder: string }> = {
  approve: { title: 'Approve', button: 'Approve the order', done: 'Approved', hint: '', placeholder: '' },
  escalate: {
    title: 'Send to the owner',
    button: 'Send to the owner',
    done: 'Sent to the owner',
    hint: 'The owner sees it in their Orders and decides. Say what they should look at.',
    placeholder: 'For example: new item with no price, or much bigger than usual',
  },
  reject: {
    title: 'Reject',
    button: 'Reject the order',
    done: 'Rejected',
    hint: 'Nothing goes to the supplier. Say why, so the chef knows.',
    placeholder: 'For example: we still have enough in the store',
  },
};
const textarea = 'mt-2';

/** The GM's and the owner's choices on an order. The database refuses whoever placed it (except the owner), whatever this shows. */
export function ReviewPanel({
  orderId,
  canEscalate,
  blocked,
  self,
  initial,
  prices,
  standing: wasStanding,
}: {
  orderId: number;
  canEscalate: boolean;
  blocked: string | null;
  self: boolean;
  initial: ItemRow[];
  prices: Record<string, number>;
  standing: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [rows, setRows] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [standing, setStanding] = useState(wasStanding);
  const [action, setAction] = useState<Exclude<Decision, 'approve'> | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  if (blocked)
    return (
      <p className="flex gap-2 rounded-xl bg-muted px-4 py-3 text-muted-foreground">
        <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
        {blocked}
      </p>
    );

  const decide = (a: Decision) =>
    start(async () => {
      setProblem(null);
      try {
        const r: ActResult = await decideOrder(orderId, {
          action: a,
          items: editing ? usedItems(rows).map(({ item, qty }) => ({ item, qty })) : null,
          standing: a === 'approve' ? standing : null,
          note,
        });
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(COPY[a].done);
        router.push('/orders');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const invalid = editing && (!usedItems(rows).length || usedItems(rows).some((r) => itemIssue(r)));
  const est = estimate(rows, prices);

  return (
    <div className="space-y-3">
      {self ? (
        <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
          This is your own order. Approving it is marked self-approved and listed for the accountant.
        </p>
      ) : null}
      {editing ? (
        <div className="rounded-2xl bg-card p-5">
          <p className="mb-3 font-semibold">Trim or change the items</p>
          <ItemsEditor rows={rows} onRows={setRows} prices={prices} label="Order" />
          <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm">
            Now about <Money kobo={est.total} className="font-semibold" />
            {est.unpriced ? `, plus ${est.unpriced} without a price` : ''}
          </p>
        </div>
      ) : (
        <Button size="lg" variant="outline" className="w-full" onClick={() => setEditing(true)}>
          <Pencil aria-hidden />
          Trim or change
        </Button>
      )}
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3">
        <span>
          <span className="flex items-center gap-2 font-medium">
            <Repeat aria-hidden className="size-4" />
            Repeat every day
          </span>
          <span className="block text-sm text-muted-foreground">Expected daily until someone stops it</span>
        </span>
        <Switch checked={standing} onCheckedChange={setStanding} />
      </label>
      {problem && !action ? <Notice tone="stop">{problem}</Notice> : null}
      <Button size="lg" className="w-full" disabled={busy || invalid} onClick={() => decide('approve')}>
        {busy && !action ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}
        {editing ? 'Approve with changes' : 'Approve'}
      </Button>
      {canEscalate ? (
        <Button
          size="lg"
          variant="secondary"
          className="w-full"
          disabled={busy || invalid}
          onClick={() => {
            setAction('escalate');
            setNote('');
            setProblem(null);
          }}
        >
          <Send aria-hidden />
          Send to the owner
        </Button>
      ) : null}
      <Button
        size="lg"
        variant="outline"
        className="w-full text-destructive hover:bg-danger-soft"
        disabled={busy}
        onClick={() => {
          setAction('reject');
          setNote('');
          setProblem(null);
        }}
      >
        <X aria-hidden />
        Reject
      </Button>

      <ResponsiveDialog
        open={action !== null}
        onOpenChange={(o) => {
          if (!o) setAction(null);
        }}
        repositionInputs={false}
      >
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{action ? COPY[action].title : ''}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>{action ? COPY[action].hint : ''}</ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="order-decision-note" className="font-semibold">
                {action === 'reject' ? 'Note (needed)' : 'Note (optional)'}
              </Label>
              <Textarea
                id="order-decision-note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={action ? COPY[action].placeholder : ''}
                className={textarea}
              />
              {problem ? (
                <p role="alert" className="mt-2 text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={busy || (action === 'reject' && !note.trim())}
                onClick={() => action && decide(action)}
              >
                {busy ? <Spinner aria-hidden /> : null}
                {action ? COPY[action].button : ''}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  );
}

/** Start or stop a standing order. Stopping it keeps today's delivery expected. */
export function StandingSwitch({
  orderId,
  running,
  disabled,
}: {
  orderId: number;
  running: boolean;
  disabled: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const flip = (on: boolean) =>
    start(async () => {
      try {
        const r = await repeatOrder(orderId, on);
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        toast.success(on ? 'Repeats every day' : 'Stopped. Today’s delivery is still expected.');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3">
      <span>
        <span className="flex items-center gap-2 font-medium">
          <Repeat aria-hidden className="size-4" />
          Repeat every day
        </span>
        <span className="block text-sm text-muted-foreground">
          {running ? 'Expected daily until someone stops it' : 'Off: expected only on its own day'}
        </span>
      </span>
      {busy ? (
        <Spinner aria-label="Saving" className="size-5 text-muted-foreground" />
      ) : (
        <Switch checked={running} disabled={disabled} onCheckedChange={flip} />
      )}
    </label>
  );
}

/**
 * After WhatsApp: the GM records that the supplier has the order, and the day they confirmed if it moved. Receivers and
 * The owner is told it's coming, and it shows as confirmed on Receive.
 */
export function SentPanel({
  orderId,
  forDate,
  today,
  canMoveDay,
}: {
  orderId: number;
  forDate: string;
  today: string;
  canMoveDay: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(forDate);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await sentToSupplier(orderId, day !== forDate ? day : null, note);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success('Marked as sent. Receivers have been told it’s coming.');
        setOpen(false);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <>
      <Button
        size="lg"
        variant="outline"
        className="w-full"
        onClick={() => {
          setDay(forDate);
          setNote('');
          setProblem(null);
          setOpen(true);
        }}
      >
        <Truck aria-hidden />
        Mark as sent to the supplier
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Sent to the supplier</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Receivers see it as confirmed under Expected, and the owner is told.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-4 px-5">
              {canMoveDay ? (
                <div>
                  <Label htmlFor="sent-day" className="font-semibold">
                    Day the supplier confirmed
                  </Label>
                  <DateField id="sent-day" min={today} className="mt-2" value={day} onChange={setDay} />
                </div>
              ) : null}
              <div>
                <Label htmlFor="sent-note" className="font-semibold">
                  Note (optional)
                </Label>
                <Textarea
                  id="sent-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="For example: Ramesh confirmed by 9am; prawns out of stock"
                  className="mt-2"
                />
              </div>
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || !day} onClick={save}>
                {busy ? <Spinner aria-hidden /> : null}Mark as sent
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
