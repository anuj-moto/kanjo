import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { toneText, type Tone } from './status';

/** A sheet that takes you somewhere: what needs you, in a sentence, with how much or how many. */
export function LinkCard({
  href,
  icon: Icon,
  title,
  note,
  tone,
  aside,
  className,
}: {
  href: string;
  icon?: LucideIcon;
  title: ReactNode;
  note?: ReactNode;
  tone?: Tone;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'group flex items-center gap-4 rounded-lg bg-card px-4 py-3.5 transition-colors hover:bg-accent/60 active:bg-accent',
        className,
      )}
    >
      {Icon ? (
        <Icon
          aria-hidden
          className={cn('size-5 shrink-0', tone ? toneText(tone) : 'text-muted-foreground')}
          strokeWidth={1.6}
        />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        {note ? <span className="mt-0.5 block text-sm text-muted-foreground">{note}</span> : null}
      </span>
      {aside ? <span className="shrink-0">{aside}</span> : null}
      <ArrowRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        strokeWidth={1.75}
      />
    </Link>
  );
}
