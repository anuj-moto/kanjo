'use client';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { type ActResult, useAct } from './use-act';

/** Up and down for one row of a list kept in the owner's order (categories, dishes, stations, tables). */
export function MoveButtons({
  id,
  name,
  first,
  last,
  move,
  disabled,
}: {
  id: string;
  name: string;
  first: boolean;
  last: boolean;
  move: (id: string, dir: number) => Promise<ActResult>;
  disabled?: boolean;
}) {
  const { busy, run } = useAct();
  const go = (dir: -1 | 1) =>
    run(async () => {
      const r = await move(id, dir);
      if (!r.ok) toast.error(r.message);
      return r;
    }, null);
  return (
    <span className="flex shrink-0 items-center">
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={`Move ${name} up`}
        disabled={disabled || busy || first}
        onClick={() => go(-1)}
      >
        <ArrowUp aria-hidden />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={`Move ${name} down`}
        disabled={disabled || busy || last}
        onClick={() => go(1)}
      >
        <ArrowDown aria-hidden />
      </Button>
    </span>
  );
}
