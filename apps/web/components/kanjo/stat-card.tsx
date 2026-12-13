import type { ReactNode } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

/**
 * The one figure a screen leads with, on the cover: a graphite card lit from one corner, the figure large and light in
 * the app's one face, its label in muted ivory. One per screen, so the eye lands on the page's main number first.
 */
export function HeroCard({
  label,
  badge,
  children,
  foot,
  href,
  className,
}: {
  label: string;
  badge?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  href?: string;
  className?: string;
  /** White, not the cover: for a second leading figure on a screen that already has the cover. */ sheet?: boolean;
}) {
  return (
    <div className={cn('relative overflow-hidden rounded-xl border px-5 pt-5 pb-5', className)}>
      {href ? <EntriesLink href={href} label={label} /> : null}
      <div className="flex items-center justify-between gap-3">
        <span className="label-caps">{label}</span>
        {badge}
      </div>
      <div className="mt-6 text-foreground">{children}</div>
      {foot ? <div className="mt-6 max-w-prose border-t pt-4 text-sm text-muted-foreground">{foot}</div> : null}
    </div>
  );
}

/** A figure on a sheet of its own: what it is in small type, the figure, a short line under it. */
export function StatCard({
  label,
  icon: Icon,
  children,
  note,
  className,
  href,
}: {
  label: string;
  icon?: LucideIcon;
  children: ReactNode;
  note?: ReactNode;
  className?: string;
  href?: string;
}) {
  return (
    <div
      className={cn(
        'relative min-w-0 rounded-xl border p-4 sm:p-5',
        href && 'transition-colors hover:bg-accent/50',
        className,
      )}
    >
      {href ? <EntriesLink href={href} label={label} /> : null}
      <div className="flex items-start justify-between gap-2 label-caps">
        <span>{label}</span>
        {Icon ? <Icon aria-hidden className="size-4 shrink-0 opacity-70" strokeWidth={1.6} /> : null}
      </div>
      <div className="mt-4">{children}</div>
      {note ? <div className="mt-2 text-[0.8125rem] leading-snug text-muted-foreground">{note}</div> : null}
    </div>
  );
}

/** The whole card opens the entries behind its figure. */
function EntriesLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      aria-label={`${label}: the entries behind it`}
      className="absolute inset-0 z-10 rounded-[inherit] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    />
  );
}
