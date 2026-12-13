'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { CircleCheck, Flame, Package, Soup, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { RequestResult } from '@/server/requests';
import { sendRequest } from './actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/kanjo/date-field';

const KINDS = [
  { value: 'food', label: 'Food', hint: 'Not on a supplier order', icon: Soup },
  { value: 'operational', label: 'Operational', hint: 'Gas, cleaning, supplies', icon: Flame },
  { value: 'maintenance', label: 'Repair', hint: 'Something broken', icon: Wrench },
  { value: 'other', label: 'Other', hint: 'Anything else', icon: Package },
] as const;
const field = 'mt-2';

/** Anything the kitchen or the floor needs that isn't a supplier order. It goes to the GM, or to the owner if the GM asks. */
export function RequestForm({
  sendsTo,
  today,
  readOnly,
}: {
  sendsTo: 'gm' | 'owner' | 'self';
  today: string;
  readOnly: boolean;
}) {
  const [busy, start] = useTransition();
  const [kind, setKind] = useState('');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [estimate, setEstimate] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [result, setResult] = useState<RequestResult | null>(null);

  const problem = readOnly
    ? 'You are viewing as someone else, so sending is switched off.'
    : !kind
      ? 'Pick what kind of request it is.'
      : title.trim().length < 3
        ? 'Say what you need in a few words.'
        : null;
  const send = () =>
    start(async () => {
      try {
        setResult(await sendRequest({ kind, title, details, estimate, neededBy }));
      } catch (e) {
        unstable_rethrow(e);
        toast.error(UNREACHABLE);
      }
    });
  const to = sendsTo === 'owner' ? 'the owner' : 'the GM';

  if (result?.ok) {
    return (
      <div className="rounded-2xl bg-card p-5">
        <span className="grid size-12 place-items-center rounded-md bg-success-soft text-success">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h2 className="mt-3 font-title text-lg font-semibold">
          {result.status === 'approved'
            ? 'Request saved'
            : `Sent to ${result.status === 'escalated' ? 'the owner' : 'the GM'}`}
        </h2>
        <p className="mt-1 text-muted-foreground">
          {result.status === 'approved'
            ? 'Your own requests stand at once, marked as yours for the accountant.'
            : 'You’ll get a notification when it’s decided.'}
        </p>
        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <Button asChild size="lg" variant="outline">
            <Link href={`/requests/${result.id}`}>See the request</Link>
          </Button>
          <Button
            size="lg"
            onClick={() => {
              setKind('');
              setTitle('');
              setDetails('');
              setEstimate('');
              setNeededBy('');
              setResult(null);
            }}
          >
            Ask for something else
          </Button>
        </div>
      </div>
    );
  }

  const item =
    'h-auto flex-col items-start gap-0.5 rounded-2xl bg-card px-3.5 py-3 text-left hover:bg-muted/50 data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:ring-1 data-[state=on]:ring-primary';
  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-2 font-semibold">What kind of request?</legend>
        <ToggleGroup
          type="single"
          spacing={2}
          value={kind}
          onValueChange={(k) => {
            if (k) setKind(k);
          }}
          className="grid w-full grid-cols-2"
        >
          {KINDS.map((k) => (
            <ToggleGroupItem key={k.value} value={k.value} className={item}>
              <span className="flex items-center gap-2 text-base font-semibold">
                <k.icon aria-hidden className="size-4" />
                {k.label}
              </span>
              <span className="text-xs font-normal text-muted-foreground">{k.hint}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </fieldset>
      <div>
        <Label htmlFor="req-title" className="text-base font-semibold">
          What do you need?
        </Label>
        <Input
          id="req-title"
          className="mt-2"
          maxLength={120}
          placeholder="For example: gas cylinder refill"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="req-details" className="font-semibold">
          Details (optional)
        </Label>
        <Textarea
          id="req-details"
          rows={3}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          placeholder="Why it’s needed, how many, who to call"
          className={field}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="req-estimate" className="font-semibold">
            Rough cost (optional)
          </Label>
          <div className="relative">
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3.5 mt-1 -translate-y-1/2 text-muted-foreground"
            >
              ₹
            </span>
            <Input
              id="req-estimate"
              inputMode="decimal"
              placeholder="0"
              className="mt-2 pl-8 figures"
              value={estimate}
              onChange={(e) => setEstimate(e.target.value)}
            />
          </div>
        </div>
        <div>
          <Label htmlFor="req-needed" className="font-semibold">
            Needed by (optional)
          </Label>
          <DateField id="req-needed" min={today} className="mt-2" value={neededBy} onChange={setNeededBy} />
        </div>
      </div>
      {result && !result.ok ? <Notice tone="stop">{result.message}</Notice> : null}
      <div>
        <Button size="lg" className="w-full" disabled={busy || !!problem} onClick={send}>
          {busy ? <Spinner aria-hidden /> : null}
          {sendsTo === 'self' ? 'Save the request' : `Send to ${to}`}
        </Button>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {problem ??
            (sendsTo === 'gm'
              ? 'The GM decides, or sends it on to the owner.'
              : sendsTo === 'owner'
                ? 'The owner decides your requests.'
                : 'Marked as your own for the accountant.')}
        </p>
      </div>
    </div>
  );
}
