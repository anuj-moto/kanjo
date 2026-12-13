'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Lock, Pencil, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { DetailsFields, LinesEditor, kobo, type DetailsValue, type LineInput } from '@/components/kanjo/bill/fields';
import { ChecksList } from '@/components/kanjo/checks-list';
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
import type { Action, ActResult } from '@/server/exceptions';
import { fixException, resolveException } from '../actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/kanjo/combobox';
import { MoneyInput } from '@/components/kanjo/money-input';

interface Initial extends DetailsValue {
  supplierId: string;
  total: string;
  lines: LineInput[];
}

const COPY: Record<Action, { title: string; button: string; needsNote: boolean; done: string }> = {
  accept: { title: 'Mark correct', button: 'Mark correct and post', needsNote: true, done: 'Posted' },
  approve: { title: 'Approve', button: 'Approve and post', needsNote: false, done: 'Approved and posted' },
  escalate: { title: 'Send to the owner', button: 'Send to the owner', needsNote: false, done: 'Sent to the owner' },
  reject: { title: 'Reject', button: 'Reject the bill', needsNote: true, done: 'Rejected' },
};

/** The GM's and the owner's choices on a stopped bill. The database refuses anyone who entered it, whatever this shows. */
export function ResolvePanel({
  exceptionId,
  isOwner,
  self,
  blocked,
  assignedRole,
  suppliers,
  initial,
}: {
  exceptionId: number;
  isOwner: boolean;
  self: boolean;
  blocked: string | null;
  assignedRole: 'gm' | 'owner';
  suppliers: { id: string; name: string }[];
  initial: Initial;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [fixing, setFixing] = useState(false);
  const [fix, setFix] = useState<Initial>(initial);
  const [problem, setProblem] = useState<ActResult | null>(null);

  if (blocked)
    return (
      <Notice tone="quiet" icon={Lock} role="status">
        {blocked}
      </Notice>
    );

  const finished = (r: ActResult, success: string) => {
    if (r.kind === 'done') {
      toast.success(
        r.status === 'exception'
          ? r.assignedRole === 'owner'
            ? 'Still stopped. Now with the owner.'
            : 'Still stopped by a check.'
          : success,
      );
      router.push('/exceptions');
      router.refresh();
    } else setProblem(r);
  };
  const run = (work: () => Promise<ActResult>, success: string) =>
    start(async () => {
      setProblem(null);
      try {
        finished(await work(), success);
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const needsNote = action ? COPY[action].needsNote || (self && (action === 'approve' || action === 'accept')) : false;

  const choices: Action[] = isOwner ? ['approve', 'reject'] : ['accept', 'escalate', 'reject'];
  return (
    <div className="space-y-2">
      {self ? (
        <Notice tone="wait">
          This is your own bill. Clearing it is marked self-approved and listed for the accountant at month end.
        </Notice>
      ) : null}
      {isOwner && assignedRole === 'gm' ? (
        <p className="text-sm text-muted-foreground">This one is with the GM. You can still act on it.</p>
      ) : null}
      {choices.map((a) => (
        <Button
          key={a}
          size="lg"
          variant={a === 'accept' || a === 'approve' ? 'default' : a === 'reject' ? 'outline' : 'secondary'}
          className={`w-full ${a === 'reject' ? 'text-destructive hover:bg-danger-soft hover:text-destructive' : ''}`}
          onClick={() => {
            setAction(a);
            setNote('');
            setProblem(null);
          }}
        >
          {a === 'reject' ? <X aria-hidden /> : a === 'escalate' ? <Send aria-hidden /> : <CircleCheck aria-hidden />}
          {COPY[a].title}
        </Button>
      ))}
      <Button
        size="lg"
        variant="outline"
        className="w-full"
        onClick={() => {
          setFixing(true);
          setProblem(null);
        }}
      >
        <Pencil aria-hidden />
        Fix and re-check
      </Button>

      {/* Approve, mark correct, send on, reject: each asks for the note it needs. */}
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
              <ResponsiveDialogDescription>
                {action === 'accept'
                  ? 'The bill really says this. It posts as it is, with your note.'
                  : action === 'approve'
                    ? 'It posts as it is, over the limit.'
                    : action === 'escalate'
                      ? 'The owner will see it in their approvals.'
                      : 'Nothing goes into the books. Say why, so the receiver knows.'}
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="note" className="font-semibold">
                {needsNote ? 'Note (needed)' : 'Note (optional)'}
              </Label>
              <Textarea
                id="note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  action === 'reject'
                    ? 'For example: wrong outlet, returned to the supplier'
                    : 'For example: price confirmed with the supplier by phone'
                }
                className="mt-2"
              />
              {problem?.kind === 'invalid' ? (
                <p role="alert" className="mt-2 text-sm font-medium text-destructive">
                  {problem.message}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={busy || (needsNote && !note.trim())}
                onClick={() => action && run(() => resolveException(exceptionId, action, note), COPY[action].done)}
              >
                {busy ? <Spinner aria-hidden /> : null}
                {action ? COPY[action].button : ''}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      {/* Fix: correct what was entered from the paper; every check runs again, and it posts only if all pass. */}
      <ResponsiveDialog open={fixing} onOpenChange={setFixing} repositionInputs={false}>
        <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[92dvh]">
          <div className="mx-auto w-full max-w-lg overflow-y-auto">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Fix and re-check</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Correct anything that doesn&apos;t match the paper. Every check runs again.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-6 px-5">
              <div>
                <Label htmlFor="fix-supplier" className="text-base font-semibold">
                  Supplier
                </Label>
                <Combobox
                  id="fix-supplier"
                  className="mt-2"
                  value={fix.supplierId}
                  onValueChange={(supplierId) => setFix({ ...fix, supplierId })}
                  placeholder="Pick the supplier"
                  title="Supplier"
                  searchPlaceholder="Find a supplier"
                  emptyText="No supplier by that name."
                  options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
              <div>
                <Label htmlFor="fix-total" className="text-base font-semibold">
                  Total on the paper
                </Label>
                <MoneyInput
                  id="fix-total"
                  className="mt-2"
                  value={fix.total}
                  onChange={(e) => setFix({ ...fix, total: e.target.value })}
                />
              </div>
              <DetailsFields value={fix} onChange={(patch) => setFix({ ...fix, ...patch })} />
              <div>
                <p className="mb-2 text-base font-semibold">Lines</p>
                <LinesEditor lines={fix.lines} total={kobo(fix.total)} onLines={(lines) => setFix({ ...fix, lines })} />
              </div>
              {problem?.kind === 'invalid' ? <Notice tone="stop">{problem.message}</Notice> : null}
              {problem?.kind === 'checked' ? (
                <div className="space-y-2">
                  <p role="alert" className="font-medium text-destructive">
                    Still not ready to post:
                  </p>
                  <ChecksList checks={problem.outcome.checks} />
                </div>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={busy}
                onClick={() =>
                  run(() => fixException(exceptionId, { ...fix, mode: fix.mode ?? '' }), 'Fixed and posted')
                }
              >
                {busy ? <Spinner aria-hidden /> : null}Re-check and post
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  );
}
