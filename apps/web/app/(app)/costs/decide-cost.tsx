'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { COST_HEADS } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { judgeCost, sendCostOn } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TillNote } from '@/components/kanjo/till-note';

type Mode = 'choose' | 'reject' | 'forward';

/**
 * Whoever decides a cost approves it (changing its kind if needed) or rejects it with a reason. The GM may send it on to
 * the owner with a note instead, and at or above the major amount that is all they can do.
 */
export function DecideCost({
  id,
  head,
  canApprove = true,
  canForward = false,
  majorNote,
}: {
  id: number;
  head: string;
  canApprove?: boolean;
  canForward?: boolean;
  majorNote?: string;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [h, setH] = useState(head);
  const [mode, setMode] = useState<Mode>('choose');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const run = (act: 'approve' | 'reject' | 'forward') =>
    start(async () => {
      setProblem(null);
      try {
        const r = act === 'forward' ? await sendCostOn(id, note) : await judgeCost(id, act === 'approve', note, h);
        if (!r.ok) {
          if (act === 'approve' && r.till) {
            setTill(r.message);
            setNote('');
          } else setProblem(r.message);
          return;
        }
        toast.success(act === 'approve' ? 'Approved and posted' : act === 'forward' ? 'Sent to the owner' : 'Rejected');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const open = (m: Mode) => {
    setMode(m);
    setTill(null);
    setNote('');
    setProblem(null);
  };
  return (
    <div className="mt-3 space-y-2">
      {canApprove ? (
        <Select value={h} onValueChange={setH}>
          <SelectTrigger aria-label="Kind of cost" className="w-full">
            <SelectValue placeholder="Kind of cost" />
          </SelectTrigger>
          <SelectContent>
            {COST_HEADS.map((x) => (
              <SelectItem key={x.code} value={x.code}>
                {x.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : majorNote ? (
        <p className="text-sm text-muted-foreground">{majorNote}</p>
      ) : null}
      {mode === 'reject' ? (
        <div className="flex gap-2">
          <Input
            aria-label="Why it’s rejected"
            placeholder="Why it’s rejected"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button variant="destructive" disabled={busy || !note.trim()} onClick={() => run('reject')}>
            {busy ? <Spinner aria-hidden /> : null}Reject
          </Button>
        </div>
      ) : mode === 'forward' ? (
        <div className="flex gap-2">
          <Input
            aria-label="Why it should go ahead"
            placeholder="Why it should go ahead"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button disabled={busy || note.trim().length < 3} onClick={() => run('forward')}>
            {busy ? <Spinner aria-hidden /> : <Send aria-hidden />}Send
          </Button>
        </div>
      ) : (
        <>
          {till ? <TillNote message={till} value={note} onChange={setNote} /> : null}
          <div className="grid grid-cols-2 gap-2">
            {canApprove ? (
              <Button disabled={busy || (!!till && !note.trim())} onClick={() => run('approve')}>
                {busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Approve
              </Button>
            ) : canForward ? (
              <Button onClick={() => open('forward')}>
                <Send aria-hidden />
                Send to the owner
              </Button>
            ) : null}
            <Button
              variant="outline"
              className="text-destructive hover:bg-danger-soft"
              disabled={busy}
              onClick={() => open('reject')}
            >
              <X aria-hidden />
              Reject
            </Button>
            {canApprove && canForward ? (
              <Button variant="secondary" className="col-span-2" disabled={busy} onClick={() => open('forward')}>
                <Send aria-hidden />
                Send to the owner
              </Button>
            ) : null}
          </div>
        </>
      )}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
