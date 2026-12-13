'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Camera, CircleAlert, CircleX, Clock, List, Plus, Send } from 'lucide-react';
import { cn } from 'cn';
import { formatRupees, type Check } from '@kanjo/core';
import type { ReceiveResult } from '@/server/receive';
import { ChecksList } from '@/components/kanjo/checks-list';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SuccessMark } from '@/components/kanjo/success-mark';

type Of<K extends ReceiveResult['kind']> = Extract<ReceiveResult, { kind: K }>;

function Head({
  tone,
  icon,
  title,
  sub,
  children,
}: {
  tone: 'ok' | 'wait' | 'stop';
  icon: ReactNode;
  title: string;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center pt-4 text-center">
      <span
        className={cn(
          'grid size-16 animate-in place-items-center rounded-md duration-300 zoom-in-50 fade-in motion-reduce:animate-none',
          tone === 'ok'
            ? 'bg-success-soft text-success'
            : tone === 'wait'
              ? 'bg-warning-soft text-warning'
              : 'bg-danger-soft text-destructive',
        )}
      >
        {icon}
      </span>
      <h1 className="mt-4 font-title text-xl font-semibold">{title}</h1>
      {sub ? <p className="mt-1 max-w-sm text-muted-foreground">{sub}</p> : null}
      {children}
    </div>
  );
}

function Next({ onAnother }: { onAnother: () => void }) {
  return (
    <div className="space-y-2">
      <Button size="lg" className="w-full" onClick={onAnother}>
        <Plus aria-hidden />
        Receive another bill
      </Button>
      <Button size="lg" variant="secondary" className="w-full" asChild>
        <Link href="/bills">
          <List aria-hidden />
          See my bills
        </Link>
      </Button>
    </div>
  );
}

export function PostedResult({ result, onAnother }: { result: Of<'posted'>; onAnother: () => void }) {
  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center pt-6 text-center">
        <SuccessMark />
        <h1 className="mt-4 font-title text-xl font-semibold">Bill posted</h1>
      </div>
      <Card className="gap-0 py-0">
        <div className="border-b px-5 py-6 text-center">
          <Money kobo={result.total} variant="hero" />
        </div>
        <dl className="space-y-3.5 px-5 py-5 text-[0.9375rem]">
          {[
            ['Supplier', result.supplierName],
            ['Paid', result.mode === 'credit' ? 'On credit' : 'Cash, from the cash counter'],
            ['In the books', `${longDate(result.businessDate)}, entry ${result.entryId}`],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="text-right font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <ChecksList checks={result.outcome.checks} />
      <Next onAnother={onAnother} />
    </div>
  );
}

/** A check stopped the bill and it was saved for the GM, or for the owner when it's over a limit or the GM entered it. */
export function ReviewerResult({ result, onAnother }: { result: Of<'exception'>; onAnother: () => void }) {
  const who = result.assignedRole === 'owner' ? 'the owner' : 'the GM';
  return (
    <div className="space-y-6">
      <Head
        tone="wait"
        icon={<Clock aria-hidden className="size-9" />}
        title={`With ${who}`}
        sub={`Saved, but not in the books yet. ${who === 'the owner' ? 'The owner' : 'The GM'} will check it against the photos. Keep the paper.`}
      >
        <Money kobo={result.total} variant="stat" className="mt-3" />
        <p className="mt-1 text-muted-foreground">{result.supplierName}</p>
      </Head>
      <ChecksList checks={result.outcome.checks} />
      <Next onAnother={onAnother} />
    </div>
  );
}

/** The total typed from the paper and Claude's reading disagree: retake the photo, or let the GM look at the paper. */
export function MismatchResult({
  result,
  readTotals,
  onRetake,
  onSend,
  sending,
}: {
  result: Of<'checked'>;
  readTotals: [number | null, number | null];
  onRetake: () => void;
  onSend: () => void;
  sending: boolean;
}) {
  const [r1, r2] = readTotals;
  return (
    <div className="space-y-6">
      <Head
        tone="wait"
        icon={<CircleAlert aria-hidden className="size-9" />}
        title="The total doesn't match the reading"
        sub="Your total stays as you typed it. If the photo is blurred or cut off, retake it. If the paper really says this, send it to the GM."
      >
        <dl className="mt-4 w-full max-w-xs divide-y rounded-2xl bg-card text-left">
          {(
            [
              ['You typed', result.total],
              ['Reading 1', r1],
              ['Reading 2', r2],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex justify-between px-4 py-2.5">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-semibold figures">{v !== null ? formatRupees(v) : 'Unclear'}</dd>
            </div>
          ))}
        </dl>
      </Head>
      <div className="space-y-2">
        <Button size="lg" className="w-full" onClick={onRetake}>
          <Camera aria-hidden />
          Retake the bill photo
        </Button>
        <Button size="lg" variant="outline" className="w-full" disabled={sending} onClick={onSend}>
          <Send aria-hidden />
          Send to the GM
        </Button>
      </div>
    </div>
  );
}

/** The same invoice is already in the books. Most often a resend; when it really is a new bill, the owner can let it through. */
export function DuplicateResult({
  result,
  onAsk,
  onAnother,
  asking,
}: {
  result: Of<'checked'>;
  onAsk: () => void;
  onAnother: () => void;
  asking: boolean;
}) {
  return (
    <div className="space-y-6">
      <Head
        tone="stop"
        icon={<CircleX aria-hidden className="size-9" />}
        title="Already in the books"
        sub={`This invoice from ${result.supplierName} was entered before, so nothing was added.`}
      />
      <div className="space-y-2">
        <Button size="lg" className="w-full" onClick={onAnother}>
          <Plus aria-hidden />
          Receive another bill
        </Button>
        <Button size="lg" variant="outline" className="w-full" disabled={asking} onClick={onAsk}>
          It&apos;s a different bill: ask the owner
        </Button>
      </div>
    </div>
  );
}

/** Something is missing or unclear. Nothing was saved; each failed check leads back to the step that fixes it. */
export function NotPostedResult({
  result,
  onFix,
  onReview,
}: {
  result: Of<'checked'>;
  onFix: (c: Check) => void;
  onReview: () => void;
}) {
  return (
    <div className="space-y-6">
      <Head
        tone="stop"
        icon={<CircleX aria-hidden className="size-9" />}
        title="Not posted. Something is missing."
        sub="Add what's missing, then post again. Nothing went into the books."
      />
      <ChecksList
        checks={result.outcome.checks}
        action={(c) => (
          <Button type="button" size="sm" variant="outline" onClick={() => onFix(c as Check)}>
            Fix it
          </Button>
        )}
      />
      <Button size="lg" variant="outline" className="w-full" onClick={onReview}>
        Back to the bill
      </Button>
    </div>
  );
}
