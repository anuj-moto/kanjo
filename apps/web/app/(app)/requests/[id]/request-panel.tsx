'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Lock, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle } from '@/components/ki/responsive-dialog';
import { Label } from '@/components/ui/label';
import { decideRequest, markRequestDone } from '../actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

type Act = 'approve' | 'escalate' | 'reject' | 'done';
const COPY: Record<Act, { title: string; button: string; done: string; hint: string; needs: boolean }> = {
  approve: { title: 'Approve', button: 'Approve', done: 'Approved', hint: 'Whoever asked is told it’s approved.', needs: false },
  escalate: { title: 'Send to the owner', button: 'Send to the owner', done: 'Sent to the owner', hint: 'Say what the owner should look at.', needs: false },
  reject: { title: 'Reject', button: 'Reject the request', done: 'Rejected', hint: 'Say why, so whoever asked knows.', needs: true },
  done: { title: 'Mark as done', button: 'Mark as done', done: 'Marked as done', hint: 'It was bought or fixed. Add what it cost or who did it.', needs: false },
};

/** Decide a request (the GM or the owner), or mark an approved one done (whoever asked, the GM or the owner). */
export function RequestPanel({ id, choices, blocked }: { id: number; choices: Act[]; blocked: string | null }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [act, setAct] = useState<Act | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  if (blocked) return <p className="flex gap-2 rounded-xl bg-muted px-4 py-3 text-muted-foreground"><Lock aria-hidden className="mt-0.5 size-4 shrink-0" />{blocked}</p>;
  if (!choices.length) return null;

  const run = () => act && start(async () => {
    setProblem(null);
    try {
      const r = act === 'done' ? await markRequestDone(id, note) : await decideRequest(id, act, note);
      if (!r.ok) { setProblem(r.message); return; }
      toast.success(COPY[act].done);
      setAct(null);
      router.refresh();
    } catch { toast.error(UNREACHABLE); }
  });

  return (
    <div className="space-y-2">
      {choices.map((a) => (
        <Button key={a} size="lg" variant={a === 'approve' || a === 'done' ? 'default' : a === 'reject' ? 'outline' : 'secondary'}
          className={`w-full ${a === 'reject' ? 'bg-card text-destructive hover:bg-danger-soft' : ''}`} onClick={() => { setAct(a); setNote(''); setProblem(null); }}>
          {a === 'reject' ? <X aria-hidden /> : a === 'escalate' ? <Send aria-hidden /> : <CircleCheck aria-hidden />}{COPY[a].title}
        </Button>
      ))}
      <ResponsiveDialog open={act !== null} onOpenChange={(o) => { if (!o) setAct(null); }} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{act ? COPY[act].title : ''}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>{act ? COPY[act].hint : ''}</ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="request-note" className="font-semibold">{act && COPY[act].needs ? 'Note (needed)' : 'Note (optional)'}</Label>
              <Textarea id="request-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)}
                className="mt-2" />
              {problem ? <p role="alert" className="mt-2 text-sm font-medium text-destructive">{problem}</p> : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || (!!act && COPY[act].needs && !note.trim())} onClick={run}>
                {busy ? <Spinner aria-hidden /> : null}{act ? COPY[act].button : ''}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  );
}
