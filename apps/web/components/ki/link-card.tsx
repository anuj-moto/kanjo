import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { toneSoft, toneText, type Tone } from './status';

/** A card that takes you somewhere: what needs you, in a sentence, with how much or how many. */
export function LinkCard({ href, icon: Icon, title, note, tone, aside, className }: { href: string; icon?: LucideIcon; title: ReactNode; note?: ReactNode; tone?: Tone; aside?: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cn('group flex items-center gap-3.5 rounded-2xl border border-border/70 bg-card px-4 py-4 shadow-card transition-[background-color,transform] duration-150 hover:bg-accent/40 active:scale-[0.985]', className)}>
      {Icon ? (
        <span className={cn('grid size-10 shrink-0 place-items-center rounded-full', tone ? cn(toneSoft(tone), toneText(tone)) : 'bg-muted text-foreground')}>
          <Icon aria-hidden className="size-5" />
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        {note ? <span className="mt-0.5 block text-sm text-muted-foreground">{note}</span> : null}
      </span>
      {aside ? <span className="shrink-0">{aside}</span> : null}
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}
