'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from 'cn';
import {
  ResponsiveDialog,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from './responsive-dialog';

const DAY_MS = 86_400_000;
const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthOf = (d: string) => d.slice(0, 7);
const shift = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

/**
 * Picking a day from a month's calendar. The day on screen is filled in, today is ringed, a day with entries in the
 * books carries a dot, and days still to come can't be picked. The arrows turn the month; it never goes past this one.
 */
export function DayCalendar({
  basePath,
  date,
  today,
  withEntries,
  trigger,
}: {
  basePath: string;
  date: string;
  today: string;
  /** The days that have entries. */ withEntries: string[];
  trigger: ReactNode;
}) {
  const [month, setMonth] = useState(monthOf(date));
  const has = new Set(withEntries);
  const first = at(`${month}-01`);
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday first
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: count }, (_, i) => iso(first + i * DAY_MS)),
  ];
  const last = month >= monthOf(today);
  const turn =
    'grid size-11 place-items-center rounded-lg border border-foreground/25 outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';
  return (
    <ResponsiveDialog
      onOpenChange={(open) => {
        if (open) setMonth(monthOf(date));
      }}
    >
      <ResponsiveDialogTrigger asChild>{trigger}</ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-sm">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Pick a day</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>A dot marks a day with entries in the books.</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <div className="px-5 pb-6">
            <div className="mb-4 flex items-center justify-between gap-3">
              <button
                type="button"
                aria-label="The month before"
                className={turn}
                onClick={() => setMonth(shift(month, -1))}
              >
                <ChevronLeft aria-hidden className="size-5" strokeWidth={1.75} />
              </button>
              <p aria-live="polite" className="font-title text-lg font-semibold">
                {MONTH.format(first)}
              </p>
              <button
                type="button"
                aria-label="The month after"
                disabled={last}
                className={turn}
                onClick={() => setMonth(shift(month, 1))}
              >
                <ChevronRight aria-hidden className="size-5" strokeWidth={1.75} />
              </button>
            </div>
            <div aria-hidden className="grid grid-cols-7 pb-2">
              {WEEK.map((w) => (
                <span key={w} className="text-center label-caps text-xs">
                  {w}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-y-1">
              {cells.map((d, i) => {
                if (!d) return <span key={`gap-${i}`} />;
                const on = d === date,
                  future = d > today,
                  n = Number(d.slice(8));
                const face = (
                  <>
                    <span
                      className={cn(
                        'grid size-10 place-items-center rounded-full text-[0.9375rem] font-semibold figures transition-colors',
                        on
                          ? 'bg-foreground text-background'
                          : future
                            ? 'text-muted-foreground/40'
                            : cn(
                                'text-foreground group-hover:bg-foreground/10 group-active:bg-foreground/15',
                                d === today && 'text-brand ring-1 ring-brand',
                              ),
                      )}
                    >
                      {n}
                    </span>
                    <span className={cn('size-1 rounded-full', has.has(d) ? 'bg-brand' : 'bg-transparent')} />
                  </>
                );
                return future ? (
                  <span key={d} aria-hidden className="flex h-13 flex-col items-center justify-center gap-1">
                    {face}
                  </span>
                ) : (
                  <ResponsiveDialogClose key={d} asChild>
                    <Link
                      href={`${basePath}?date=${d}`}
                      aria-current={on ? 'date' : undefined}
                      aria-label={`${d === today ? 'Today, ' : ''}${LONG.format(at(d))}${has.has(d) ? ', has entries' : ''}`}
                      className="group flex h-13 flex-col items-center justify-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {face}
                    </Link>
                  </ResponsiveDialogClose>
                );
              })}
            </div>
            {date !== today ? (
              <ResponsiveDialogClose asChild>
                <Link
                  href={basePath}
                  className="mt-4 flex h-12 items-center justify-center border border-foreground/25 text-sm font-semibold transition-colors outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Back to today
                </Link>
              </ResponsiveDialogClose>
            ) : null}
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
