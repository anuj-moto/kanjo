import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronLeft, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Card } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { SpotIcon } from './spot-icon';

/**
 * The top of every screen: a back link on detail screens, the title, one line under it, and at most one action.
 * `wide` lets a screen of tables use more of a large display (the shell's main column widens when it sees data-wide).
 */
export function PageHeader({ title, subtitle, action, className, back, wide }: {
  title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string; back?: { href: string; label: string }; wide?: boolean;
}) {
  return (
    <header data-wide={wide ? '' : undefined} className={cn('mb-6', className)}>
      {back ? (
        <Link href={back.href} className="-ml-1.5 mb-3 inline-flex h-9 items-center gap-0.5 rounded-md pr-2 pl-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-11">
          <ChevronLeft aria-hidden className="size-4" />{back.label}
        </Link>
      ) : null}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[1.875rem] leading-9 font-bold tracking-[-0.03em] sm:text-[2.125rem] sm:leading-10">{title}</h1>
          {subtitle ? <div className="mt-1 text-[0.9375rem] text-muted-foreground">{subtitle}</div> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}

export function Section({ title, aside, description, children, className }: { title: string; aside?: ReactNode; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('mt-10 first:mt-0', className)}>
      <div className="mb-3 px-0.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-bold tracking-[-0.015em]">{title}</h2>
          {aside ? <div className="text-sm text-muted-foreground">{aside}</div> : null}
        </div>
        {description ? <div className="mt-0.5 text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A card holding rows or a list; rows inside bring their own dividers. */
export function ListCard({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={cn('gap-0 overflow-hidden py-0', className)}>{children}</Card>;
}

/** Label on the left, figure on the right. A total row carries the accountant's single-over, double-under rule. */
export function Row({ label, note, children, total }: { label: ReactNode; note?: ReactNode; children: ReactNode; total?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between gap-4 py-3.5', total ? 'font-semibold' : 'border-b last:border-b-0')}>
      <div className="min-w-0">
        <div>{label}</div>
        {note ? <div className="mt-0.5 text-sm text-muted-foreground">{note}</div> : null}
      </div>
      <div className={cn('figures shrink-0 text-right', total && 'total-rule py-1')}>{children}</div>
    </div>
  );
}

/** An empty screen is an invitation, not a dead end: an icon that fits the moment, a title, what to do next. */
export function EmptyState({ icon, title, children, action, className }: { icon?: LucideIcon; title?: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <Empty className={cn('gap-4 rounded-2xl bg-card px-6 py-10 shadow-card md:p-12', className)}>
      <EmptyHeader>
        {icon ? <SpotIcon icon={icon} className="mb-3" /> : null}
        {title ? <EmptyTitle className="text-lg font-bold tracking-[-0.01em]">{title}</EmptyTitle> : null}
        {children ? <EmptyDescription className="max-w-xs">{children}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/** The small version, for a section with nothing in it yet: the icon beside one line, inside the page's flow. */
export function EmptyNote({ icon, children, className }: { icon: LucideIcon; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center gap-3.5 rounded-2xl bg-card px-4 py-3.5 shadow-card', className)}>
      <SpotIcon icon={icon} size="sm" />
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
