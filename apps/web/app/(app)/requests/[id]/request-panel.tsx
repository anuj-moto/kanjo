'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Camera, CircleCheck, Lock, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { COST_HEADS, formatRupees, type Kobo } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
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
import { decideRequest, markRequestDone } from '../actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MoneyInput } from '@/components/kanjo/money-input';
import { TillNote } from '@/components/kanjo/till-note';

type Act = 'approve' | 'escalate' | 'reject' | 'done';
const COPY: Record<Act, { title: string; button: string; done: string; hint: string; needs: boolean }> = {
  approve: {
    title: 'Approve',
    button: 'Approve',
    done: 'Approved',
    hint: 'Whoever asked is told it’s approved.',
    needs: false,
  },
  escalate: {
    title: 'Send to the owner',
    button: 'Send to the owner',
    done: 'Sent to the owner',
    hint: 'Say what the owner should look at.',
    needs: false,
  },
  reject: {
    title: 'Reject',
    button: 'Reject the request',
    done: 'Rejected',
    hint: 'Say why, so whoever asked knows.',
    needs: true,
  },
  done: {
    title: 'Mark as done',
    button: 'Mark as done',
    done: 'Marked as done',
    hint: 'Say what it actually cost and how it was paid. It goes into the books as a cost.',
    needs: false,
  },
};

export interface Limits {
  major: Kobo;
  estimate: Kobo | null;
  owner: boolean;
}

/** Decide a request (the GM or the owner), or mark an approved one done with what it cost (whoever asked, the GM or the owner). */
export function RequestPanel({
  id,
  choices,
  blocked,
  limits,
  majorOnly,
}: {
  id: number;
  choices: Act[];
  blocked: string | null;
  limits: Limits;
  majorOnly?: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [act, setAct] = useState<Act | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [spent, setSpent] = useState('yes');
  const [actual, setActual] = useState('');
  const [paidBy, setPaidBy] = useState('');
  const [head, setHead] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const [tillNote, setTillNote] = useState('');
  if (blocked)
    return (
      <p className="flex gap-2 rounded-xl bg-muted px-4 py-3 text-muted-foreground">
        <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
        {blocked}
      </p>
    );
  if (!choices.length) return null;

  const needsPhoto = paidBy === 'cash' || paidBy === 'staff';
  const doneReady =
    spent === 'no' || (actual.trim() && paidBy && head && (!needsPhoto || photo) && (!till || tillNote.trim()));
  const needsNote = act ? COPY[act].needs || (act === 'escalate' && majorOnly) : false;

  const run = () =>
    act &&
    start(async () => {
      setProblem(null);
      try {
        let r: Awaited<ReturnType<typeof markRequestDone>>;
        if (act === 'done') {
          const fd = new FormData();
          for (const [k, val] of Object.entries({ id: String(id), spent, actual, paidBy, head, note, tillNote }))
            fd.set(k, val);
          if (photo && needsPhoto) fd.set('photo', photo);
          r = await markRequestDone(fd);
        } else r = await decideRequest(id, act, note);
        if (!r.ok) {
          if (act === 'done' && r.till) setTill(r.message);
          else setProblem(r.message);
          return;
        }
        toast.success(
          act === 'done' && r.status === 'proposed'
            ? `Done. The cost waits for ${r.waitsFor === 'gm' ? 'the GM' : 'the owner'}`
            : act === 'done' && r.status === 'posted'
              ? 'Done, and the cost is posted'
              : COPY[act].done,
        );
        setAct(null);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  const pill =
    'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';
  const over = limits.estimate !== null ? (Math.floor((limits.estimate * 120) / 100) as Kobo) : null;
  return (
    <div className="space-y-2">
      {choices.map((a) => (
        <Button
          key={a}
          size="lg"
          variant={a === 'approve' || a === 'done' ? 'default' : a === 'reject' ? 'outline' : 'secondary'}
          className={`w-full ${a === 'reject' ? 'bg-card text-destructive hover:bg-danger-soft' : ''}`}
          onClick={() => {
            setAct(a);
            setNote('');
            setProblem(null);
            setTill(null);
            setTillNote('');
          }}
        >
          {a === 'reject' ? <X aria-hidden /> : a === 'escalate' ? <Send aria-hidden /> : <CircleCheck aria-hidden />}
          {COPY[a].title}
        </Button>
      ))}
      {majorOnly ? (
        <p className="text-sm text-muted-foreground">
          At {formatRupees(limits.major)} or more the owner decides. Send it on with a note, or reject it.
        </p>
      ) : null}
      <ResponsiveDialog
        open={act !== null}
        onOpenChange={(o) => {
          if (!o) setAct(null);
        }}
        repositionInputs={false}
      >
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{act ? COPY[act].title : ''}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>{act ? COPY[act].hint : ''}</ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="max-h-[60vh] space-y-4 overflow-y-auto px-5">
              {act === 'done' ? (
                <>
                  <ToggleGroup
                    type="single"
                    spacing={2}
                    aria-label="Did it cost anything"
                    value={spent}
                    onValueChange={(x) => {
                      if (x) setSpent(x);
                    }}
                    className="flex w-full"
                  >
                    <ToggleGroupItem value="yes" className={pill}>
                      It cost money
                    </ToggleGroupItem>
                    <ToggleGroupItem value="no" className={pill}>
                      Nothing spent
                    </ToggleGroupItem>
                  </ToggleGroup>
                  {spent === 'yes' ? (
                    <>
                      <div>
                        <Label htmlFor="done-actual" className="font-semibold">
                          What it actually cost
                        </Label>
                        <MoneyInput
                          id="done-actual"
                          className="mt-2"
                          value={actual}
                          onChange={(e) => setActual(e.target.value)}
                          placeholder="0"
                        />
                        {!limits.owner ? (
                          <p className="mt-1.5 text-sm text-muted-foreground">
                            {over !== null
                              ? `Up to ${formatRupees(over)} (the estimate plus 20%) and under ${formatRupees(limits.major)}, it posts now. More waits for the owner.`
                              : `Under ${formatRupees(limits.major)} it posts now; more waits for the owner.`}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <p id="done-paid" className="text-sm font-semibold">
                          Paid from
                        </p>
                        <ToggleGroup
                          type="single"
                          spacing={2}
                          aria-labelledby="done-paid"
                          value={paidBy}
                          onValueChange={(x) => {
                            if (x) {
                              setPaidBy(x);
                              setTill(null);
                            }
                          }}
                          className="mt-2 grid w-full grid-cols-2"
                        >
                          <ToggleGroupItem value="cash" className={pill}>
                            The cash counter
                          </ToggleGroupItem>
                          <ToggleGroupItem value="staff" className={pill}>
                            My own money
                          </ToggleGroupItem>
                          <ToggleGroupItem value="accrued" className={pill}>
                            Owed to the supplier
                          </ToggleGroupItem>
                          {limits.owner ? (
                            <ToggleGroupItem value="bank" className={pill}>
                              Bank
                            </ToggleGroupItem>
                          ) : null}
                        </ToggleGroup>
                      </div>
                      <div>
                        <Label htmlFor="done-head" className="font-semibold">
                          Kind of cost
                        </Label>
                        <Select value={head} onValueChange={setHead}>
                          <SelectTrigger id="done-head" className="mt-2 w-full">
                            <SelectValue placeholder="Pick the kind of cost" />
                          </SelectTrigger>
                          <SelectContent>
                            {COST_HEADS.map((x) => (
                              <SelectItem key={x.code} value={x.code}>
                                {x.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {needsPhoto ? (
                        <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3">
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="sr-only"
                            aria-label="Photo of the bill"
                            onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
                          />
                          {photo ? (
                            <CircleCheck aria-hidden className="size-5 text-success" />
                          ) : (
                            <Camera aria-hidden className="size-5 text-foreground" />
                          )}
                          <span className="text-sm font-medium">{photo ? photo.name : 'Take a photo of the bill'}</span>
                        </label>
                      ) : null}
                      {till ? <TillNote message={till} value={tillNote} onChange={setTillNote} /> : null}
                    </>
                  ) : null}
                </>
              ) : null}
              <div>
                <Label htmlFor="request-note" className="font-semibold">
                  {needsNote ? 'Note (needed)' : 'Note (optional)'}
                </Label>
                <Textarea
                  id="request-note"
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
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
              <Button
                size="lg"
                disabled={busy || (needsNote && !note.trim()) || (act === 'done' && !doneReady)}
                onClick={run}
              >
                {busy ? <Spinner aria-hidden /> : null}
                {act ? COPY[act].button : ''}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  );
}
