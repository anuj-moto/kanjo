import Link from 'next/link';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { DayCalendar } from './day-calendar';
import { DayPicker, type DayOption } from './day-picker';

/** Earlier and later days either side of the day button. */
export function DaySwitcher({
  basePath,
  current,
  prev,
  next,
  days,
}: {
  basePath: string;
  current: DayOption;
  prev: DayOption | null;
  next: DayOption | null;
  days: DayOption[];
}) {
  const step = (d: DayOption | null, which: 'Earlier' | 'Later') => {
    const Icon = which === 'Earlier' ? ChevronLeft : ChevronRight;
    return d ? (
      <Button asChild variant="outline" size="icon" className="size-9 pointer-coarse:size-11">
        <Link href={`${basePath}?date=${d.date}`} aria-label={`${which} day: ${d.label}`}>
          <Icon aria-hidden className="size-5" />
        </Link>
      </Button>
    ) : (
      <Button
        variant="outline"
        size="icon"
        className="size-9 pointer-coarse:size-11"
        disabled
        aria-label={`No ${which.toLowerCase()} day`}
      >
        <Icon aria-hidden className="size-5" />
      </Button>
    );
  };
  return (
    <div className="flex items-center gap-1.5">
      {step(prev, 'Earlier')}
      <DayPicker basePath={basePath} current={current} days={days} />
      {step(next, 'Later')}
    </div>
  );
}

const DAY_MS = 86_400_000;
const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const LONG = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/**
 * Moving between days, the way a calendar does it: one step back, one step forward, and a calendar that lists every
 * day with entries. It sits beside the date it changes, so there is one date on screen and one way to change it.
 * Forward stops at today.
 */
export function DayNav({
  basePath,
  date,
  today,
  days,
  className,
}: {
  basePath: string;
  date: string;
  today: string;
  days: DayOption[];
  className?: string;
}) {
  const prev = iso(at(date) - DAY_MS);
  const next = date < today ? iso(at(date) + DAY_MS) : null;
  const cell =
    'grid size-10 place-items-center rounded-lg border border-foreground/30 text-foreground outline-none transition-colors hover:border-foreground/60 hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <nav aria-label="Change the day" className={cn('flex shrink-0 items-center gap-1.5', className)}>
      <Link href={`${basePath}?date=${prev}`} aria-label={`The day before: ${LONG.format(at(prev))}`} className={cell}>
        <ChevronLeft aria-hidden className="size-5" strokeWidth={1.75} />
      </Link>
      {next ? (
        <Link href={`${basePath}?date=${next}`} aria-label={`The day after: ${LONG.format(at(next))}`} className={cell}>
          <ChevronRight aria-hidden className="size-5" strokeWidth={1.75} />
        </Link>
      ) : (
        <span aria-hidden className={cn(cell, 'pointer-events-none opacity-30')}>
          <ChevronRight className="size-5" strokeWidth={1.75} />
        </span>
      )}
      <DayCalendar
        basePath={basePath}
        date={date}
        today={today}
        withEntries={days.map((d) => d.date)}
        trigger={
          <button type="button" aria-label="Pick another day" className={cell}>
            <CalendarDays aria-hidden className="size-5" strokeWidth={1.6} />
          </button>
        }
      />
    </nav>
  );
}

const SHORT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const LETTER = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });

/** A phone's day control: the date as a button of its own in the outlet bar at the top of the screen; it opens the month's calendar. */
export function DayInBar({
  basePath,
  date,
  today,
  days,
}: {
  basePath: string;
  date: string;
  today: string;
  days: DayOption[];
}) {
  return (
    <DayCalendar
      basePath={basePath}
      date={date}
      today={today}
      withEntries={days.map((d) => d.date)}
      trigger={
        <button
          type="button"
          aria-label={`${LONG.format(at(date))}. Pick another day`}
          className="flex h-14 w-full items-center gap-2 px-3.5 text-left transition-colors outline-none focus-visible:bg-foreground/10 active:bg-foreground/10"
        >
          <span className="min-w-0 flex-1">
            <span className={cn('block text-sm leading-5 font-semibold', date === today && 'text-brand')}>
              {date === today ? 'Today' : LETTER.format(at(date))}
            </span>
            <span className="block text-xs leading-4 whitespace-nowrap text-muted-foreground figures">
              {SHORT.format(at(date))}
            </span>
          </span>
          <ChevronDown aria-hidden className="size-4 shrink-0 opacity-60" />
        </button>
      }
    />
  );
}
