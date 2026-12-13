import { cn } from 'cn';
import { LINE_STATUS_LABEL } from '@kanjo/core';
import type { LineGroup } from './lines';

/** Dishes as a list: "2 × Paneer tikka", the kitchen's note under it, and the status word when asked for. */
export function LineGroups({
  groups,
  showStatus,
  large,
  className,
}: {
  groups: LineGroup[];
  showStatus?: boolean;
  large?: boolean;
  className?: string;
}) {
  if (!groups.length) return null;
  return (
    <ul className={cn('space-y-1.5', className)}>
      {groups.map((g) => {
        const gone = g.status === 'cancelled' || g.status === 'voided';
        return (
          <li key={g.key} className={cn('flex items-baseline gap-2', large ? 'text-lg' : 'text-[0.9375rem]')}>
            <span className={cn('shrink-0 font-bold figures', gone && 'text-muted-foreground')}>{g.ids.length} ×</span>
            <span className="min-w-0 flex-1">
              <span className={cn('font-medium', gone && 'text-muted-foreground line-through')}>{g.name}</span>
              {g.note ? (
                <span className={cn('block text-muted-foreground italic', large ? 'text-base' : 'text-sm')}>
                  “{g.note}”
                </span>
              ) : null}
            </span>
            {showStatus || gone ? (
              <span
                className={cn('shrink-0 text-sm font-semibold', gone ? 'text-destructive' : 'text-muted-foreground')}
              >
                {LINE_STATUS_LABEL[g.status]}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
