'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { Camera, CircleCheck } from 'lucide-react';
import { toast } from 'sonner';
import { COST_HEADS } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MoneyInput } from '@/components/kanjo/money-input';
import { sendSpend } from './actions';
import { DateField } from '@/components/kanjo/date-field';

/**
 * Money someone spent for the outlet (cleaning cloths, a plumber, an auto to the market), handed in with a photo of the
 * bill: paid from their own pocket, so it's owed back to them, or from the cash counter. It waits for whoever decides it.
 */
export function SpendForm({
  sendsTo,
  today,
  readOnly,
}: {
  sendsTo: 'gm' | 'owner' | 'self';
  today: string;
  readOnly: boolean;
}) {
  const [busy, start] = useTransition();
  const [what, setWhat] = useState('');
  const [amount, setAmount] = useState('');
  const [head, setHead] = useState('');
  const [paidBy, setPaidBy] = useState('staff');
  const [spentOn, setSpentOn] = useState(today);
  const [photo, setPhoto] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const to = sendsTo === 'owner' ? 'the owner' : 'the GM';

  const send = () =>
    start(async () => {
      setProblem(null);
      const fd = new FormData();
      for (const [k, val] of Object.entries({ what, amount, head, paidBy, spentOn, note })) fd.set(k, val);
      if (photo) fd.set('photo', photo);
      try {
        const r = await sendSpend(fd);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        setDone(r.status ?? 'proposed');
      } catch (e) {
        unstable_rethrow(e);
        toast.error(UNREACHABLE);
      }
    });
  const reset = () => {
    setWhat('');
    setAmount('');
    setHead('');
    setPaidBy('staff');
    setSpentOn(today);
    setPhoto(null);
    setNote('');
    setProblem(null);
    setDone(null);
  };

  if (done) {
    return (
      <div className="rounded-2xl bg-card p-5">
        <span className="grid size-12 place-items-center rounded-md bg-success-soft text-success">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h2 className="mt-3 font-title text-lg font-semibold">
          {done === 'posted' ? 'Spend posted' : `Sent to ${to}`}
        </h2>
        <p className="mt-1 text-muted-foreground">
          {done === 'posted'
            ? 'It’s in the books, marked as your own for the accountant.'
            : paidBy === 'staff'
              ? `Once ${to} approves it, it’s owed back to you until it’s paid from the cash counter or the bank.`
              : `It goes into the books when ${to} approves it.`}
        </p>
        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <Button asChild size="lg" variant="outline">
            <Link href="/spends">See my spends</Link>
          </Button>
          <Button size="lg" onClick={reset}>
            Hand in another
          </Button>
        </div>
      </div>
    );
  }
  const pill =
    'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';
  return (
    <div className="space-y-5">
      <div>
        <Label htmlFor="spend-what" className="font-semibold">
          What it was for
        </Label>
        <Input
          id="spend-what"
          className="mt-2"
          value={what}
          onChange={(e) => setWhat(e.target.value)}
          placeholder="Cleaning cloths from the market"
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="spend-amount" className="font-semibold">
            Amount
          </Label>
          <MoneyInput
            id="spend-amount"
            className="mt-2"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
          />
        </div>
        <div>
          <Label htmlFor="spend-date" className="font-semibold">
            Date on the bill
          </Label>
          <DateField id="spend-date" max={today} className="mt-2" value={spentOn} onChange={setSpentOn} />
        </div>
      </div>
      <div>
        <Label htmlFor="spend-head" className="font-semibold">
          Kind of cost
        </Label>
        <Select value={head} onValueChange={setHead}>
          <SelectTrigger id="spend-head" className="mt-2 w-full">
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
      <div>
        <p className="text-sm font-semibold" id="spend-paid">
          Paid from
        </p>
        <ToggleGroup
          type="single"
          spacing={2}
          aria-labelledby="spend-paid"
          value={paidBy}
          onValueChange={(x) => {
            if (x) setPaidBy(x);
          }}
          className="mt-2 flex w-full"
        >
          <ToggleGroupItem value="staff" className={pill}>
            My own money
          </ToggleGroupItem>
          <ToggleGroupItem value="cash" className={pill}>
            The cash counter
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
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
      <div>
        <Label htmlFor="spend-note" className="font-semibold">
          Note (optional)
        </Label>
        <Textarea id="spend-note" rows={2} className="mt-2" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div>
        <Button
          size="lg"
          className="w-full"
          disabled={readOnly || busy || what.trim().length < 2 || !amount.trim() || !head || !photo}
          onClick={send}
        >
          {busy ? <Spinner aria-hidden /> : null}
          {sendsTo === 'self' ? 'Post the spend' : `Send to ${to}`}
        </Button>
        {problem ? (
          <p role="alert" className="mt-2 text-sm font-medium text-destructive">
            {problem}
          </p>
        ) : (
          <p className="mt-2 text-center text-sm text-muted-foreground">
            {sendsTo === 'gm'
              ? 'The GM decides, or sends a big one on to the owner.'
              : sendsTo === 'owner'
                ? 'The owner decides your spends.'
                : 'Marked as your own for the accountant.'}
          </p>
        )}
      </div>
    </div>
  );
}
