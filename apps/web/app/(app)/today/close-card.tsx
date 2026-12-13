import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, CircleDashed, Lock } from 'lucide-react';
import type { Gate } from '@kanjo/core';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Status } from '@/components/kanjo/status';

/**
 * The day's close, at a glance. Before the close: a segment per check (green once it passes), the next few checks still
 * to do with what each needs, and the way on. Once the day is locked without a close, it can't be closed until the owner
 * unlocks it, so the card says that instead of offering a close that would fail. After the close: how it went.
 */
export function CloseCard({
  href,
  gates,
  closed,
  locked,
  unlock,
  footer,
}: {
  href: string;
  gates: Gate[];
  /** Set once the day is closed. */
  closed: { clean: boolean; streak: number; note: string } | null;
  /** The day is locked and takes no entries, so a close can't post. */
  locked: boolean;
  /** The owner's Unlock button, when they can unlock it; otherwise the card says who can. */
  unlock: ReactNode;
  footer?: ReactNode;
}) {
  if (closed) {
    return (
      <div>
        <Link
          href={href}
          className="flex items-center gap-3 px-5 py-4 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent"
        >
          <span className="min-w-0 flex-1">
            <Status tone={closed.clean ? 'ok' : 'wait'}>
              {closed.clean ? `A clean close, ${closed.streak} in a row` : 'Closed with a cash difference'}
            </Status>
            <span className="mt-1 block text-sm text-muted-foreground">{closed.note}</span>
          </span>
          <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </Link>
        {footer}
      </div>
    );
  }

  const passing = gates.filter((g) => g.ok).length;
  const todo = gates.filter((g) => !g.ok);
  const shown = todo.slice(0, 3);
  return (
    <div>
      <div className="px-5 pt-4 pb-5">
        {/* A meter, filled from the left: as many segments lit as checks pass, whichever checks those are. */}
        <div
          role="meter"
          aria-label="Checks passing"
          aria-valuemin={0}
          aria-valuemax={gates.length}
          aria-valuenow={passing}
          className="flex gap-1"
        >
          {gates.map((g, i) => (
            <span
              key={g.key}
              className={cn('h-1.5 flex-1 rounded-full', i < passing ? 'bg-success' : 'bg-foreground/12')}
            />
          ))}
        </div>
        <p className="mt-3 text-sm font-semibold">
          {todo.length === 0 ? 'Every check passes. Ready to close.' : `${passing} of ${gates.length} checks pass`}
        </p>

        {shown.length ? (
          <>
            <p className="mt-4 label-caps">Still to do</p>
            <ul className="mt-2 space-y-2.5">
              {shown.map((g) => (
                <li key={g.key} className="flex items-start gap-2.5 text-sm">
                  <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} />
                  <span className="min-w-0">
                    <span className="block">{g.label}</span>
                    {g.detail ? <span className="block text-muted-foreground">{g.detail}</span> : null}
                  </span>
                </li>
              ))}
              {todo.length > shown.length ? (
                <li className="pl-6.5 text-sm text-muted-foreground">and {todo.length - shown.length} more</li>
              ) : null}
            </ul>
          </>
        ) : (
          <p className="mt-2 flex items-center gap-2 text-sm text-success">
            <Check aria-hidden className="size-4" />
            The report, the slip and the cash count agree.
          </p>
        )}

        {locked ? (
          <div className="mt-4 rounded-xl bg-muted px-4 py-3 text-sm">
            <p className="flex items-center gap-2 font-semibold">
              <Lock aria-hidden className="size-4 shrink-0" />
              This day is locked
            </p>
            <p className="mt-1 text-muted-foreground">
              {unlock
                ? 'Unlock it to post the close. It locks again by itself.'
                : 'Only the owner can unlock it to close.'}
            </p>
            {unlock ? <div className="mt-3">{unlock}</div> : null}
          </div>
        ) : (
          <Button asChild variant={todo.length ? 'outline' : 'default'} className="mt-4 w-full">
            <Link href={href}>
              {todo.length ? 'Continue closing' : 'Close the day'}
              <ArrowRight aria-hidden />
            </Link>
          </Button>
        )}
      </div>
      {footer}
    </div>
  );
}
