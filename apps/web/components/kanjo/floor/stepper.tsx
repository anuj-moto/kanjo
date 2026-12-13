'use client';
import { Minus, Plus } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';

/** A whole number between `min` and `max`, with large − and + for busy hands; the figure itself can be typed too. */
export function Stepper({
  id,
  label,
  value,
  onChange,
  min = 1,
  max = 99,
  size = 'default',
  className,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  size?: 'default' | 'lg';
  className?: string;
}) {
  const lg = size === 'lg';
  const set = (n: number) => onChange(Math.min(max, Math.max(min, Number.isFinite(n) ? Math.round(n) : min)));
  return (
    <div className={cn('inline-flex items-center gap-2', className)} role="group" aria-label={label}>
      <Button
        type="button"
        variant="outline"
        size={lg ? 'icon-lg' : 'icon'}
        disabled={value <= min}
        onClick={() => set(value - 1)}
        aria-label={`One less: ${label.toLowerCase()}`}
      >
        <Minus aria-hidden />
      </Button>
      <input
        id={id}
        inputMode="numeric"
        pattern="[0-9]*"
        aria-label={label}
        value={String(value)}
        onChange={(e) => {
          const n = Number(e.target.value.replace(/\D/g, ''));
          if (e.target.value === '' || n === 0) onChange(min);
          else set(n);
        }}
        className={cn(
          'h-11 w-14 rounded-md border border-input bg-background text-center text-lg font-semibold figures outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/15',
          lg && 'h-12 w-16 text-xl',
        )}
      />
      <Button
        type="button"
        variant="outline"
        size={lg ? 'icon-lg' : 'icon'}
        disabled={value >= max}
        onClick={() => set(value + 1)}
        aria-label={`One more: ${label.toLowerCase()}`}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}
