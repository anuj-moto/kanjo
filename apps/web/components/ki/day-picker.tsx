'use client';
import Link from 'next/link';
import { CalendarDays, Check, ChevronDown } from 'lucide-react';
import { cn } from 'cn';
import { ResponsiveDialog, ResponsiveDialogClose, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogTrigger } from './responsive-dialog';

export interface DayOption { date: string; label: string; isToday: boolean }

/** The current day as a pill; tapping lists every day with entries. Labels arrive formatted from the server. */
export function DayPicker({ basePath, current, days }: { basePath: string; current: DayOption; days: DayOption[] }) {
  return (
    <ResponsiveDialog>
      <ResponsiveDialogTrigger asChild>
        <button type="button" className="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full border bg-card px-4 font-semibold transition-colors hover:bg-accent/60">
          <CalendarDays aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{current.isToday ? `Today, ${current.label}` : current.label}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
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
                    <Link href={`${basePath}?date=${d.date}`} aria-current={on ? 'date' : undefined}
                      className={cn('flex h-13 items-center gap-3 rounded-xl border px-4 font-medium transition-colors', on ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent/60')}>
                      <span className="flex-1">{d.label}</span>
                      {d.isToday ? <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', on ? 'bg-primary-foreground/15' : 'bg-muted text-muted-foreground')}>Today</span> : null}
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
