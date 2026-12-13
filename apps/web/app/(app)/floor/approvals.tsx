'use client';
import { useState, useTransition, type ReactNode } from 'react';
import { Check, Lock, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { ReasonDialog } from '@/components/kanjo/floor/reason-dialog';
import { useArmed } from '@/components/kanjo/floor/use-armed';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { decideApproval, withdrawDiscountRequest } from './actions';

/**
 * A void or a discount waiting for a manager: Approve, or Refuse with an optional note. A discount over the business's
 * limit only the owner approves; the GM may still refuse it, so the table isn't kept waiting for the owner. The person
 * who asked for a discount (a waiter) may withdraw it while it waits. A card that has just arrived keeps its buttons
 * disabled for a moment.
 */
export function ApprovalCard({
  kind,
  id,
  title,
  children,
  needsOwner,
  mine,
  manager,
  owner,
  readOnly,
  onDone,
}: {
  kind: 'void' | 'discount';
  id: number;
  title: string;
  children: ReactNode;
  needsOwner: boolean;
  mine: boolean;
  manager: boolean;
  owner: boolean;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [busy, start] = useTransition();
  const armed = useArmed();
  const [refusing, setRefusing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const canApprove = manager && (!needsOwner || owner);
  const canWithdraw = !manager && mine && kind === 'discount';
  const off = busy || readOnly || !armed;

  const decide = (approve: boolean, note: string) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await decideApproval(kind, id, approve, note);
        if (!r.ok) {
          if (refusing) setProblem(r.message);
          else toast.error(r.message);
          onDone();
          return;
        }
        toast.success(approve ? 'Approved' : 'Refused');
        setRefusing(false);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const withdraw = () =>
    start(async () => {
      try {
        const r = await withdrawDiscountRequest(id);
        if (!r.ok) toast.error(r.message);
        else toast.success('Discount withdrawn');
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  return (
    <article aria-label={title} className="rounded-2xl bg-card p-5">
      <h3 className="font-bold">{title}</h3>
      <div className="mt-1 space-y-0.5 text-sm text-muted-foreground">{children}</div>
      {manager ? (
        <>
          {needsOwner && !owner ? (
            <p className="mt-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <Lock aria-hidden className="size-4" />
              Over the discount limit: only the owner approves it. You can refuse it.
            </p>
          ) : null}
          <div className={canApprove ? 'mt-3 grid grid-cols-2 gap-2' : 'mt-3 grid gap-2'}>
            <Button
              variant="outline"
              className="text-destructive hover:bg-danger-soft"
              disabled={off}
              onClick={() => {
                setProblem(null);
                setRefusing(true);
              }}
            >
              <X aria-hidden />
              Refuse
            </Button>
            {canApprove ? (
              <Button disabled={off} onClick={() => decide(true, '')}>
                {busy && !refusing ? <Spinner aria-hidden /> : <Check aria-hidden />}Approve
              </Button>
            ) : null}
          </div>
        </>
      ) : canWithdraw ? (
        <>
          <p className="mt-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Lock aria-hidden className="size-4" />
            {needsOwner ? 'Over the discount limit: waiting for the owner' : 'Waiting for the GM or the owner'}
          </p>
          <Button variant="outline" className="mt-2 w-full" disabled={off} onClick={withdraw}>
            {busy ? <Spinner aria-hidden /> : <Undo2 aria-hidden />}Withdraw
          </Button>
        </>
      ) : (
        <p className="mt-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <Lock aria-hidden className="size-4" />
          {needsOwner ? 'Over the discount limit: the owner decides it' : 'Waiting for the GM or the owner'}
        </p>
      )}
      <ReasonDialog
        open={refusing}
        onOpenChange={setRefusing}
        title={kind === 'void' ? 'Refuse the void' : 'Refuse the discount'}
        description={kind === 'void' ? 'The dish stays on the bill.' : 'The bill stays as it is.'}
        label="Note"
        optional
        placeholder="For example: the guest ate it"
        confirm="Refuse"
        destructive
        busy={busy}
        problem={problem}
        onConfirm={(note) => decide(false, note)}
      />
    </article>
  );
}
