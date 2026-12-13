'use client';
import { useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Drawer as Vaul } from 'vaul';
import { cn } from 'cn';
import { useDesktopDialog } from '@/components/hooks/use-media-query';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { InPanel } from './responsive-dialog';

const DAY_MS = 86_400_000;
const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => isoOf(at(d) + n * DAY_MS);
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const SHORT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthOf = (d: string) => d.slice(0, 7);
const shift = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
/** Today in India, where every outlet is. */
const indiaToday = () => isoOf(Date.now() + 5.5 * 3600_000);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A date in a form, picked from the app's own calendar (the same one Today's days use) instead of the browser's.
 * A popover under the field on a wide screen, a sheet on a phone. Days outside min and max can't be picked; the
 * arrow keys move a day or a week, Page Up and Down a month. Controlled with value and onChange, or left to itself
 * with defaultValue; with name it posts the date (YYYY-MM-DD) like a native field.
 */
export function DateField({
  id,
  name,
  value: controlled,
  defaultValue = '',
  onChange,
  min,
  max,
  placeholder = 'Pick a date',
  title = 'Pick a date',
  clearable,
  disabled,
  invalid,
  className,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
}: {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  title?: string;
  /** Offer "Clear", for an optional date such as a filter. */ clearable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  'aria-describedby'?: string;
  'aria-label'?: string;
}) {
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const set = (v: string) => {
    if (controlled === undefined) setOwn(v);
    onChange?.(v);
  };
  const [open, setOpen] = useState(false);
  const desktop = useDesktopDialog();
  const nested = useContext(InPanel);
  const today = indiaToday();
  const valid = DATE.test(value) ? value : '';

  const trigger = (
    <button
      id={id}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      onClick={desktop ? undefined : () => setOpen(true)}
      className={cn(
        'flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm transition-[border-color,box-shadow] outline-none pointer-coarse:h-12 pointer-coarse:text-base',
        'focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
    >
      <span className={cn('min-w-0 truncate', !valid && 'text-muted-foreground')}>
        {valid ? SHORT.format(at(valid)) : placeholder}
      </span>
      <CalendarDays aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );

  const pick = (d: string) => {
    set(d);
    setOpen(false);
  };
  const grid = (
    <MonthGrid
      value={valid}
      today={today}
      min={min}
      max={max}
      onPick={pick}
      clearable={clearable}
      onClear={() => pick('')}
    />
  );
  const hidden = name ? <input type="hidden" name={name} value={valid} /> : null;

  if (desktop) {
    return (
      <>
        <Popover open={open} onOpenChange={setOpen} modal>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-4" aria-label={title}>
            {grid}
          </PopoverContent>
        </Popover>
        {hidden}
      </>
    );
  }
  const Root = nested ? Vaul.NestedRoot : Drawer;
  return (
    <>
      {trigger}
      {hidden}
      <Root open={open} onOpenChange={setOpen} repositionInputs={false}>
        <DrawerContent>
          <div className="mx-auto w-full max-w-sm">
            <DrawerHeader className="pb-1">
              <DrawerTitle>{title}</DrawerTitle>
              <DrawerDescription className="sr-only">Tap a day. The arrows turn the month.</DrawerDescription>
            </DrawerHeader>
            <div className="px-5 pb-6" data-vaul-no-drag>
              {grid}
            </div>
          </div>
        </DrawerContent>
      </Root>
    </>
  );
}

function MonthGrid({
  value,
  today,
  min,
  max,
  onPick,
  clearable,
  onClear,
}: {
  value: string;
  today: string;
  min?: string;
  max?: string;
  onPick: (d: string) => void;
  clearable?: boolean;
  onClear: () => void;
}) {
  const start = value || (max && today > max ? max : min && today < min ? min : today);
  const [month, setMonth] = useState(monthOf(start));
  const [focus, setFocus] = useState(start);
  const cellsRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    cellsRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [focus, month]);

  const allowed = (d: string) => (!min || d >= min) && (!max || d <= max);
  const first = at(`${month}-01`);
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday first
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: count }, (_, i) => isoOf(first + i * DAY_MS)),
  ];
  const canBack = !min || shift(month, -1) >= monthOf(min);
  const canOn = !max || shift(month, 1) <= monthOf(max);
  const turn =
    'grid size-10 place-items-center rounded-lg border border-foreground/25 outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';
  const quick =
    'flex h-10 flex-1 items-center justify-center rounded-md border border-foreground/25 text-sm font-semibold outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring';

  const key = (e: KeyboardEvent, d: string) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    let next: string | undefined;
    if (by) next = addDays(d, by);
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      const m = shift(monthOf(d), e.key === 'PageUp' ? -1 : 1);
      const day = Math.min(
        Number(d.slice(8)),
        new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate(),
      );
      next = `${m}-${String(day).padStart(2, '0')}`;
    } else if (e.key === 'Home') next = addDays(d, -((new Date(at(d)).getUTCDay() + 6) % 7));
    else if (e.key === 'End') next = addDays(d, 6 - ((new Date(at(d)).getUTCDay() + 6) % 7));
    if (!next || !allowed(next)) return;
    e.preventDefault();
    moved.current = true;
    setMonth(monthOf(next));
    setFocus(next);
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <button
          type="button"
          aria-label="The month before"
          disabled={!canBack}
          className={turn}
          onClick={() => setMonth(shift(month, -1))}
        >
          <ChevronLeft aria-hidden className="size-5" strokeWidth={1.75} />
        </button>
        <p aria-live="polite" className="font-title text-base font-semibold">
          {MONTH.format(first)}
        </p>
        <button
          type="button"
          aria-label="The month after"
          disabled={!canOn}
          className={turn}
          onClick={() => setMonth(shift(month, 1))}
        >
          <ChevronRight aria-hidden className="size-5" strokeWidth={1.75} />
        </button>
      </div>
      <div aria-hidden className="grid grid-cols-7 pb-1.5">
        {WEEK.map((w) => (
          <span key={w} className="text-center text-xs text-muted-foreground">
            {w}
          </span>
        ))}
      </div>
      <div ref={cellsRef} role="grid" aria-label={MONTH.format(first)} className="grid grid-cols-7 gap-y-1">
        {cells.map((d, i) => {
          if (!d) return <span key={`gap-${i}`} />;
          const on = d === value,
            can = allowed(d);
          // One day in the month takes Tab: the picked one, else the focused one, else the first that can be picked.
          const tabbable = d === (monthOf(focus) === month ? focus : cells.find((c) => c && allowed(c)));
          return (
            <button
              key={d}
              type="button"
              data-day={d}
              disabled={!can}
              tabIndex={tabbable ? 0 : -1}
              aria-pressed={on}
              aria-label={`${d === today ? 'Today, ' : ''}${LONG.format(at(d))}`}
              onClick={() => onPick(d)}
              onKeyDown={(e) => key(e, d)}
              onFocus={() => setFocus(d)}
              className="group grid h-11 place-items-center outline-none disabled:pointer-events-none"
            >
              <span
                className={cn(
                  'grid size-10 place-items-center rounded-full text-[0.9375rem] font-semibold figures transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring',
                  on
                    ? 'bg-foreground text-background'
                    : !can
                      ? 'text-muted-foreground/40'
                      : cn(
                          'text-foreground group-hover:bg-foreground/10 group-active:bg-foreground/15',
                          d === today && 'text-brand ring-1 ring-brand',
                        ),
                )}
              >
                {Number(d.slice(8))}
              </span>
            </button>
          );
        })}
      </div>
      {allowed(today) || (clearable && value) ? (
        <div className="mt-3 flex gap-2">
          {allowed(today) ? (
            <button type="button" className={quick} onClick={() => onPick(today)}>
              Today
            </button>
          ) : null}
          {clearable && value ? (
            <button type="button" className={quick} onClick={onClear}>
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
