import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { SpotIcon } from './spot-icon';

/**
 * The top of every screen: a back link on detail screens, the title, and at most one action. The title is set large and
 * in the same face as the text, larger and tighter, with nothing under it to introduce the screen; `subtitle` is only for live facts (a status, who and when).
 * `wide` gives a screen of tables a wider column.
 */
export function PageHeader({
  title,
  subtitle,
  action,
  className,
  back,
  wide,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
  back?: { href: string; label: string };
  wide?: boolean;
}) {
  return (
    <header data-wide={wide ? '' : undefined} className={cn('mb-8', className)}>
      {back ? (
        <Link
          href={back.href}
          className="mb-4 -ml-1 inline-flex h-9 items-center gap-1 rounded-md pr-3 pl-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-11"
        >
          <ArrowLeft aria-hidden className="size-4" strokeWidth={1.75} />
          {back.label}
        </Link>
      ) : null}
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <h1 className="font-page text-[2.125rem] leading-[1.1] text-balance md:text-[2.5rem]">{title}</h1>
          {subtitle ? <div className="mt-1 max-w-prose text-sm text-muted-foreground">{subtitle}</div> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}

/** A part of a screen: its name in small, firm type, anything about it on the right, then its content. */
export function Section({
  title,
  aside,
  description,
  children,
  className,
}: {
  title: string;
  aside?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('mt-10 first:mt-0', className)}>
      <div className="mb-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="label-caps">{title}</h2>
          {aside ? <div className="text-sm text-muted-foreground">{aside}</div> : null}
        </div>
        {description ? <div className="mt-1 text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A part of a screen: its name in small spaced capitals on the canvas, then one sheet of paper holding the rows. */
export function Panel({
  title,
  aside,
  children,
  className,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('min-w-0', className)}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="label-caps">{title}</h2>
        {aside ? <div className="shrink-0 text-sm font-medium text-muted-foreground">{aside}</div> : null}
      </div>
      <div className="overflow-hidden rounded-2xl bg-card">{children}</div>
    </section>
  );
}

/**
 * A list as a sheet on the page: white, round-cornered, hairlines between the rows. Rows bring their own dividers and
 * padding.
 */
export function ListCard({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('overflow-hidden rounded-2xl bg-card', className)}>{children}</div>;
}

/** Label on the left, figure on the right. A total row carries the accountant's single-over, double-under rule. */
export function Row({
  label,
  note,
  children,
  total,
}: {
  label: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  total?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-4 py-3',
        total ? 'font-semibold' : 'border-b last:border-b-0',
      )}
    >
      <div className="min-w-0">
        <div>{label}</div>
        {note ? <div className="mt-0.5 text-sm text-muted-foreground">{note}</div> : null}
      </div>
      <div className={cn('shrink-0 text-right figures', total && 'py-1 total-rule')}>{children}</div>
    </div>
  );
}

/** An empty screen is an invitation, not a dead end: an icon that fits the moment, a title, what to do next, on a sheet. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <Empty className={cn('gap-4 border border-solid bg-transparent px-6 py-12', className)}>
      <EmptyHeader>
        {icon ? <SpotIcon icon={icon} className="mb-4" /> : null}
        {title ? <EmptyTitle className="font-title text-lg font-semibold">{title}</EmptyTitle> : null}
        {children ? <EmptyDescription className="max-w-xs">{children}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/** The small version, for a section with nothing in it yet: the icon beside one line, on a small sheet. */
export function EmptyNote({
  icon,
  children,
  className,
}: {
  icon: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center gap-4 rounded-2xl border px-4 py-4', className)}>
      <SpotIcon icon={icon} size="sm" />
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
