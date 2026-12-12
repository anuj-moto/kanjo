'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, PackageX, Repeat, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { UNREACHABLE } from '@/lib/brand';
import { Money } from '@/components/kanjo/money';
import { StatusBadge } from '@/components/kanjo/status';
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
import { didntCome } from '../../orders/actions';
import type { ExpectedItem } from './state';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

/**
 * Today's approved and standing orders, first thing on Receive. Picking one ties the bill to it: the supplier is set
 * and the bill is checked against the order. A delivery that never came is marked here, and the GM is told.
 */
export function ExpectedToday({
  expected,
  selected,
  readOnly,
  onSelect,
}: {
  expected: ExpectedItem[];
  selected: number | null;
  readOnly: boolean;
  onSelect: (e: ExpectedItem | null) => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [missing, setMissing] = useState<ExpectedItem | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const mark = () =>
    missing &&
    start(async () => {
      setProblem(null);
      try {
        const r = await didntCome(missing.orderId, note);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        if (selected === missing.orderId) onSelect(null);
        toast.success(`Marked. The GM has been told ${missing.supplierName} didn’t come.`);
        setMissing(null);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  const waiting = expected.filter((e) => e.status === 'expected').length;
  return (
    <section className="mb-6">
      <div className="mb-2.5 flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-base font-semibold">Expected today</h2>
        <span className="text-sm text-muted-foreground">{waiting ? `${waiting} to come` : 'All done'}</span>
      </div>
      <ul className="space-y-2.5">
        {expected.map((e) => {
          const on = selected === e.orderId;
          const done = e.status !== 'expected';
          return (
            <li
              key={e.orderId}
              className={cn(
                'rounded-2xl bg-card p-3.5 transition-colors',
                on && 'border-primary ring-1 ring-primary',
                done && 'bg-card/70',
              )}
            >
              <div className="flex items-start gap-3">
                <span
                  className={cn(
                    'grid size-10 shrink-0 place-items-center rounded-md',
                    on ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {on ? <CircleCheck aria-hidden className="size-5" /> : <Truck aria-hidden className="size-5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn('truncate font-semibold', done && 'text-muted-foreground')}>
                      {e.supplierName}
                    </span>
                    <span className="shrink-0 font-semibold">{e.priced ? <Money kobo={e.total} /> : 'Not priced'}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                    {e.standing ? (
                      <Repeat aria-label="Standing order" className="mr-1 inline size-3.5 align-[-2px]" />
                    ) : null}
                    {e.items}
                  </p>
                  {e.status === 'received' ? (
                    <StatusBadge tone="ok" className="mt-2">
                      Received
                    </StatusBadge>
                  ) : null}
                  {e.status === 'didnt_come' ? (
                    <StatusBadge tone="stop" className="mt-2">
                      Didn&apos;t come{e.note ? `: ${e.note}` : ''}
                    </StatusBadge>
                  ) : null}
                </div>
              </div>
              {!done ? (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={on ? 'outline' : 'default'}
                    aria-pressed={on}
                    onClick={() => onSelect(on ? null : e)}
                  >
                    {on ? 'Not this one' : 'Receive this'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="text-destructive hover:bg-danger-soft"
                    disabled={readOnly}
                    onClick={() => {
                      setMissing(e);
                      setNote('');
                      setProblem(null);
                    }}
                  >
                    <PackageX aria-hidden />
                    Didn&apos;t come
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2.5 px-1 text-sm text-muted-foreground">
        {selected !== null
          ? 'The bill is checked against this order. Now take the photos.'
          : 'A delivery that isn’t on the list? Just take the photos.'}
      </p>

      <ResponsiveDialog
        open={missing !== null}
        onOpenChange={(o) => {
          if (!o) setMissing(null);
        }}
        repositionInputs={false}
      >
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{missing?.supplierName} didn&apos;t come</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                It&apos;s recorded for today and the GM is told at once.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="missing-note" className="font-semibold">
                Note (optional)
              </Label>
              <Textarea
                id="missing-note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="For example: driver called, coming tomorrow"
                className="mt-2"
              />
              {problem ? (
                <p role="alert" className="mt-2 text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" variant="destructive" disabled={busy} onClick={mark}>
                {busy ? <Spinner aria-hidden /> : null}Mark as didn&apos;t come
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </section>
  );
}
