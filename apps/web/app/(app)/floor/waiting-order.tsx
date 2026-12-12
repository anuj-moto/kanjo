'use client';
import { useState, useTransition } from 'react';
import { Check, Smartphone, UserRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import type { WaitingOrder } from '@/server/floor';
import { LineGroups } from '@/components/kanjo/floor/line-groups';
import { tableName } from '@/components/kanjo/floor/lines';
import { ReasonDialog } from '@/components/kanjo/floor/reason-dialog';
import { Stepper } from '@/components/kanjo/floor/stepper';
import { useArmed } from '@/components/kanjo/floor/use-armed';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { acceptGuestOrder, declineGuestOrder } from './actions';

/**
 * A guest's order waiting for a waiter. Accept sends it to the kitchen and the bar (asking how many guests when the
 * table has no open bill yet); Decline asks why, and the guest's phone shows the reason. Just arrived, both stay
 * disabled for a moment, so a tap meant for what was there before can't accept it.
 */
export function WaitingOrderCard({
  order,
  readOnly,
  onDone,
}: {
  order: WaitingOrder;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [busy, start] = useTransition();
  const armed = useArmed();
  const [asking, setAsking] = useState<'covers' | 'decline' | null>(null);
  const [covers, setCovers] = useState(order.seats ?? 2);
  const [problem, setProblem] = useState<string | null>(null);
  const table = tableName(order.tableLabel);

  const accept = (n: number | null) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await acceptGuestOrder(order.id, n);
        if (!r.ok) {
          if (asking) setProblem(r.message);
          else toast.error(r.message);
          onDone();
          return;
        }
        toast.success(`Accepted: ${table}`);
        setAsking(null);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const decline = (reason: string) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await declineGuestOrder(order.id, reason);
        if (!r.ok) {
          setProblem(r.message);
          onDone();
          return;
        }
        toast.success(`Declined: ${table}`);
        setAsking(null);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  return (
    <article
      id={`order-${order.id}`}
      aria-label={`New order at ${table}`}
      className="scroll-mt-24 rounded-2xl border-2 border-warning/40 bg-card p-4"
    >
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-lg font-bold tracking-[-0.01em]">{table}</h3>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            {order.source === 'guest' ? (
              <Smartphone aria-hidden className="size-4" />
            ) : (
              <UserRound aria-hidden className="size-4" />
            )}
            {order.source === 'guest' ? 'From a guest’s phone' : 'From staff'}, {order.placedClock}
            {order.hasVisit ? '' : '. New table'}
          </p>
        </div>
      </header>
      <LineGroups groups={order.groups} />
      {order.note ? <p className="mt-3 rounded-xl bg-muted px-3 py-2 text-sm">“{order.note}”</p> : null}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button
          size="lg"
          variant="outline"
          className="text-destructive hover:bg-danger-soft"
          disabled={busy || readOnly || !armed}
          onClick={() => {
            setProblem(null);
            setAsking('decline');
          }}
        >
          <X aria-hidden />
          Decline
        </Button>
        <Button
          size="lg"
          disabled={busy || readOnly || !armed}
          onClick={() => {
            if (order.hasVisit) accept(null);
            else {
              setProblem(null);
              setAsking('covers');
            }
          }}
        >
          {busy && !asking ? <Spinner aria-hidden /> : <Check aria-hidden />}Accept
        </Button>
      </div>

      <ResponsiveDialog
        open={asking === 'covers'}
        onOpenChange={(o) => {
          if (!o) setAsking(null);
        }}
        repositionInputs={false}
      >
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Accept: {table}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                This opens the table’s bill. The dishes go to the kitchen and the bar.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <ResponsiveDialogBody className="space-y-3">
              <Label htmlFor={`covers-${order.id}`} className="font-semibold">
                How many guests
              </Label>
              <Stepper id={`covers-${order.id}`} label="Guests" value={covers} onChange={setCovers} size="lg" />
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy} onClick={() => accept(covers)}>
                {busy ? <Spinner aria-hidden /> : <Check aria-hidden />}Accept
              </Button>
              <Button size="lg" variant="ghost" disabled={busy} onClick={() => setAsking(null)}>
                Not now
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ReasonDialog
        open={asking === 'decline'}
        onOpenChange={(o) => {
          if (!o) setAsking(null);
        }}
        title={`Decline: ${table}`}
        description="The guest’s phone shows the reason. Nothing goes to the kitchen."
        placeholder="For example: the kitchen has closed for the night"
        confirm="Decline the order"
        destructive
        busy={busy}
        problem={problem}
        onConfirm={decline}
      />
    </article>
  );
}
