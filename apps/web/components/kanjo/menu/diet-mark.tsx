import { cn } from 'cn';

export type Diet = 'veg' | 'non_veg' | 'egg';
export const DIET_LABEL: Record<Diet, string> = { veg: 'Veg', non_veg: 'Non-veg', egg: 'Egg' };

// The marks Indian menus carry: a green square with a dot for veg, a brown square with a triangle for non-veg (the FSSAI
// symbols), and an amber square with a dot for egg. Fixed colours, as printed, whatever the theme; the shape and the
// word make the difference too, never the colour alone.
const MARK: Record<Diet, { colour: string; shape: 'dot' | 'triangle' }> = {
  veg: { colour: '#1e8e3e', shape: 'dot' },
  non_veg: { colour: '#8b3a1e', shape: 'triangle' },
  egg: { colour: '#c27c0e', shape: 'dot' },
};

/** The diet mark, with its word for screen readers (and beside it, when `labelled`). */
export function DietMark({ diet, labelled, className }: { diet: Diet | null; labelled?: boolean; className?: string }) {
  if (!diet) return null;
  const m = MARK[diet];
  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground', className)}
    >
      <svg viewBox="0 0 16 16" className="size-3.5" role="img" aria-label={DIET_LABEL[diet]}>
        <rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke={m.colour} strokeWidth="1.6" />
        {m.shape === 'dot' ? (
          <circle cx="8" cy="8" r="3.6" fill={m.colour} />
        ) : (
          <path d="M8 4.2 12 11.4H4z" fill={m.colour} />
        )}
      </svg>
      {labelled ? <span aria-hidden>{DIET_LABEL[diet]}</span> : null}
    </span>
  );
}
