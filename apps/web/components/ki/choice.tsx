'use client';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from 'cn';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** One choice from a few, shown as tiles: cash or credit, which day, what kind. The chosen tile turns the brand's selected green, white text on it, in both themes. */
export function Choice({ value, onValueChange, className, children, disabled, id, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy }: {
  value: string; onValueChange: (v: string) => void; className?: string; children: ReactNode; disabled?: boolean; id?: string; 'aria-label'?: string; 'aria-labelledby'?: string;
}) {
  // Tapping the chosen tile again keeps it chosen: one is always picked.
  return (
    <ToggleGroup type="single" spacing={2} id={id} aria-label={ariaLabel} aria-labelledby={labelledBy} disabled={disabled}
      value={value} onValueChange={(v: string) => { if (v) onValueChange(v); }} className={cn('flex w-full', className)}>
      {children}
    </ToggleGroup>
  );
}

export function ChoiceItem({ className, ...props }: ComponentProps<typeof ToggleGroupItem>) {
  return (
    <ToggleGroupItem
      className={cn('group/choice h-12 flex-1 rounded-xl border border-border bg-card px-3 text-[0.9375rem] font-semibold transition-[background-color,border-color,box-shadow,transform] hover:bg-accent/50 active:scale-[0.98] data-[state=on]:border-selected data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:shadow-[0_6px_16px_-8px_rgb(12_59_46/0.6)] data-[state=on]:hover:bg-selected', className)}
      {...props} />
  );
}
