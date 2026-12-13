'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { CalendarDays, Check, ChevronDown } from 'lucide-react';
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

export interface DayOption {
  date: string;
  label: string;
  isToday: boolean;
}

/** The current day as a button; tapping lists every day with entries. Labels arrive formatted from the server. */
export function DayPicker({
  basePath,
  current,
  days,
  chip,
  trigger,
  suffix = '',
}: {
  /** Added to each day's link, after the date. */ suffix?: string;
  basePath: string;
  current: DayOption;
  days: DayOption[];
  /** A trigger of the caller's own, in place of the button. */ trigger?: ReactNode;
  /** As a square calendar button beside the day's arrows. */ chip?: boolean;
}) {
  return (
    <ResponsiveDialog>
      <ResponsiveDialogTrigger asChild>
        {trigger ? (
          trigger
        ) : chip ? (
          <button
            type="button"
            aria-label="Pick another day"
            className="grid size-11 place-items-center rounded-lg border border-foreground/25 text-foreground transition-colors outline-none hover:border-foreground/60 hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CalendarDays aria-hidden className="size-5" strokeWidth={1.6} />
          </button>
        ) : (
          <button
            type="button"
            className="flex h-9 min-w-0 flex-1 items-center justify-center gap-2 border border-foreground/30 px-3 text-sm font-medium transition-colors hover:bg-accent pointer-coarse:h-11"
          >
            <CalendarDays aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{current.isToday ? `Today, ${current.label}` : current.label}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        )}
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Pick a day</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>Days with entries you can see, newest first.</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ul className="space-y-1.5 px-5 pb-6">
            {days.map((d) => {
              const on = d.date === current.date;
              return (
                <li key={d.date}>
                  <ResponsiveDialogClose asChild>
                    <Link
                      href={`${basePath}?date=${d.date}${suffix}`}
                      aria-current={on ? 'date' : undefined}
                      className={cn(
                        'flex h-11 items-center gap-3 rounded-md border px-3.5 font-medium transition-colors',
                        on ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent/60',
                      )}
                    >
                      <span className="flex-1">{d.label}</span>
                      {d.isToday ? (
                        <span
                          className={cn(
                            'rounded-[5px] px-2 py-0.5 text-xs font-medium',
                            on ? 'bg-primary-foreground/15' : 'bg-muted text-muted-foreground',
                          )}
                        >
                          Today
                        </span>
                      ) : null}
                      {on ? <Check aria-hidden className="size-5" /> : null}
                    </Link>
                  </ResponsiveDialogClose>
                </li>
              );
            })}
          </ul>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
