import type { ReactNode } from 'react';
import { CircleCheck, CircleX } from 'lucide-react';
import { Card } from '@/components/ui/card';

export interface CheckItem {
  code: string;
  name: string;
  ok: boolean;
  detail?: string | null;
}

/** The four checks a bill gets, each with what it found. `action` adds a button beside a check that didn't pass. */
export function ChecksList({ checks, action }: { checks: CheckItem[]; action?: (c: CheckItem) => ReactNode }) {
  return (
    <Card className="gap-0 overflow-hidden py-0 text-left">
      <ul className="divide-y">
        {checks.map((c) => (
          <li key={c.code} className="flex items-start gap-3 px-4 py-3.5">
            {c.ok ? (
              <CircleCheck aria-label="Passed" className="mt-0.5 size-5 shrink-0 text-success" />
            ) : (
              <CircleX aria-label="Did not pass" className="mt-0.5 size-5 shrink-0 text-destructive" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium">{c.name}</div>
              {c.detail ? <div className="mt-0.5 text-sm text-muted-foreground">{c.detail}</div> : null}
            </div>
            {!c.ok && action ? <div className="shrink-0">{action(c)}</div> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
