'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { CircleCheck, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { COST_HEADS } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { ActResult } from '@/server/costs';
import { readCostLine, sendCost } from './actions';
import { Notice } from '@/components/kanjo/notice';
import { TillNote } from '@/components/kanjo/till-note';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/** A cost as one line ("diesel 4800 bank"): code reads it, the person checks it. The owner's posts; anyone else's goes to them. */
export function CostForm({ owner, readOnly }: { owner: boolean; readOnly: boolean }) {
  const [busy, start] = useTransition();
  const [line, setLine] = useState('');
  const [what, setWhat] = useState('');
  const [amount, setAmount] = useState('');
  const [head, setHead] = useState('');
  const [headSource, setHeadSource] = useState<'words' | 'claude' | 'person'>('person');
  const [paidBy, setPaidBy] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [result, setResult] = useState<ActResult | null>(null);
  const [tillNote, setTillNote] = useState('');

  const guard = (work: () => Promise<void>) =>
    start(async () => {
      try {
        await work();
      } catch (e) {
        unstable_rethrow(e);
        toast.error(UNREACHABLE);
      }
    });
  const read = () =>
    guard(async () => {
      const p = await readCostLine(line);
      setWhat(p.what);
      setAmount(p.amount);
      if (p.head) {
        setHead(p.head);
        setHeadSource(p.headSource ?? 'words');
      }
      if (p.paidBy) setPaidBy(p.paidBy);
      setHint(
        p.problem ??
          (p.head
            ? p.headSource === 'claude'
              ? 'Claude suggested the kind of cost. Check it.'
              : null
            : 'Pick the kind of cost.'),
      );
    });
  const send = () =>
    guard(async () => setResult(await sendCost({ line, what, amount, head, headSource, paidBy, tillNote })));
  const till = result && !result.ok && result.till && paidBy === 'cash' ? result.message : null;

  if (result?.ok) {
    return (
      <div className="rounded-2xl bg-card p-5">
        <span className="grid size-12 place-items-center rounded-md bg-success-soft text-success">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h2 className="mt-3 font-title text-lg font-semibold">
          {result.status === 'posted' ? 'Cost posted' : 'Sent to the owner'}
        </h2>
        <p className="mt-1 text-muted-foreground">
          {result.status === 'posted'
            ? 'It’s in the books, marked as your own for the accountant.'
            : 'It goes into the books when the owner approves it.'}
        </p>
        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <Button asChild size="lg" variant="outline">
            <Link href="/costs">See costs</Link>
          </Button>
          <Button
            size="lg"
            onClick={() => {
              setLine('');
              setWhat('');
              setAmount('');
              setHead('');
              setPaidBy('');
              setHint(null);
              setResult(null);
              setTillNote('');
            }}
          >
            Record another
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
        <Label htmlFor="cost-line" className="text-base font-semibold">
          The cost, in one line
        </Label>
        <div className="mt-2 flex gap-2">
          <Input
            id="cost-line"
            placeholder="diesel 4800 bank"
            value={line}
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && line.trim()) read();
            }}
          />
          <Button type="button" variant="secondary" disabled={busy || !line.trim()} onClick={read}>
            <Sparkles aria-hidden />
            Read
          </Button>
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">
          What it was, the amount, and how it was paid. Or fill the fields below.
        </p>
      </div>
      {hint ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">{hint}</p> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="cost-what" className="font-semibold">
            What for
          </Label>
          <Input
            id="cost-what"
            className="mt-2"
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder="Diesel for the generator"
          />
        </div>
        <div>
          <Label htmlFor="cost-amount" className="font-semibold">
            Amount
          </Label>
          <div className="relative">
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3.5 mt-1 -translate-y-1/2 text-muted-foreground"
            >
              ₹
            </span>
            <Input
              id="cost-amount"
              inputMode="decimal"
              className="mt-2 pl-8 text-lg font-semibold figures"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
            />
          </div>
        </div>
      </div>
      <div>
        <Label htmlFor="cost-head" className="font-semibold">
          Kind of cost
        </Label>
        <Select
          value={head}
          onValueChange={(v) => {
            setHead(v);
            setHeadSource('person');
          }}
        >
          <SelectTrigger id="cost-head" className="mt-2 w-full">
            <SelectValue placeholder="Pick one" />
          </SelectTrigger>
          <SelectContent>
            {COST_HEADS.map((h) => (
              <SelectItem key={h.code} value={h.code}>
                {h.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <fieldset>
        <legend className="mb-2 font-semibold">How was it paid?</legend>
        <ToggleGroup
          type="single"
          spacing={2}
          value={paidBy}
          onValueChange={(v) => {
            if (v) setPaidBy(v);
          }}
          className="flex w-full"
        >
          <ToggleGroupItem value="bank" className={pill}>
            Bank
          </ToggleGroupItem>
          <ToggleGroupItem value="cash" className={pill}>
            Cash
          </ToggleGroupItem>
          <ToggleGroupItem value="accrued" className={pill}>
            Still owed
          </ToggleGroupItem>
        </ToggleGroup>
      </fieldset>
      {till ? (
        <TillNote message={till} value={tillNote} onChange={setTillNote} />
      ) : result && !result.ok && !result.till ? (
        <Notice tone="stop">{result.message}</Notice>
      ) : null}
      <div>
        <Button
          size="lg"
          className="w-full"
          disabled={
            busy || readOnly || !what.trim() || !amount.trim() || !head || !paidBy || (!!till && !tillNote.trim())
          }
          onClick={send}
        >
          {busy ? <Spinner aria-hidden /> : null}
          {owner ? 'Post the cost' : 'Send to the owner'}
        </Button>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {readOnly
            ? 'You are viewing as someone else, so recording is switched off.'
            : owner
              ? 'Posts now, marked as your own for the accountant.'
              : 'The owner approves costs before they go into the books.'}
        </p>
      </div>
    </div>
  );
}
