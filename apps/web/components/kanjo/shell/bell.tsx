'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Bell as BellIcon } from 'lucide-react';
import { cn } from 'cn';

/** The header's way to what changed: a bell with a red dot while anything is unread (and the owner's due payments); the count is in its name. */
export function Bell({ count }: { count: number }) {
  const on = usePathname() === '/notifications';
  return (
    <Link
      href="/notifications"
      aria-label={count ? `Notifications, ${count} new` : 'Notifications'}
      aria-current={on ? 'page' : undefined}
      className={cn(
        'relative grid size-11 place-items-center rounded-md transition-colors hover:bg-accent',
        on && 'bg-accent',
      )}
    >
      <BellIcon aria-hidden className="size-[1.3125rem]" strokeWidth={on ? 2 : 1.6} />
      {count ? (
        <span
          aria-hidden
          className="absolute top-2.5 right-2.5 size-2.5 rounded-full bg-destructive ring-2 ring-background"
        />
      ) : null}
    </Link>
  );
}
