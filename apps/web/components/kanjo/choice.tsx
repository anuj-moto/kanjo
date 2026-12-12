'use client';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from 'cn';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** One choice from a few, shown as pills: cash or credit, which day, what kind. The chosen pill turns ink, the page colour on it, in both themes. */
export function Choice({
  value,
  onValueChange,
  className,
  children,
  disabled,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
}: {
  value: string;
  onValueChange: (v: string) => void;
  className?: string;
  children: ReactNode;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  // Tapping the chosen tile again keeps it chosen: one is always picked.
  return (
    <ToggleGroup
      type="single"
      spacing={2}
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      disabled={disabled}
      value={value}
      onValueChange={(v: string) => {
        if (v) onValueChange(v);
      }}
      className={cn('flex w-full', className)}
    >
      {children}
    </ToggleGroup>
  );
}

export function ChoiceItem({ className, ...props }: ComponentProps<typeof ToggleGroupItem>) {
  return (
    <ToggleGroupItem
      className={cn(
        'group/choice h-10 flex-1 rounded-md border border-rule bg-transparent px-3.5 text-sm font-medium transition-[background-color,border-color,color] hover:border-foreground/35 data-[state=on]:border-selected data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:hover:bg-selected pointer-coarse:h-12',
        className,
      )}
      {...props}
    />
  );
}
