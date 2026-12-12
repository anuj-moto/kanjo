import type { ReactNode } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

export interface SummaryFigure {
  key: string;
  label: string;
  /** A shorter name for the narrow cells under the lead. */ short?: string;
  value: ReactNode;
  note?: ReactNode;
  href?: string;
}

/**
 * The top of a screen on a phone: one black card with the figure that matters set large, and up to three more in a
 * row under it. Each opens what is behind it. Wider screens show the same figures as their own cards instead.
 */
/** A figure's cell: a link to its entries when it has one, otherwise plain. */
function Cell({ f, children, cls }: { f: SummaryFigure; children: ReactNode; cls: string }) {
  return f.href ? (
    <Link href={f.href} className={cn(cls, 'outline-none focus-visible:bg-foreground/10 active:bg-foreground/5')}>
      {children}
    </Link>
  ) : (
    <div className={cls}>{children}</div>
  );
}

export function SummaryCard({
  lead,
  rest,
  className,
}: {
  lead: SummaryFigure;
  rest: SummaryFigure[];
  className?: string;
}) {
  return (
    <section className={cn('text-foreground', className)}>
      <Cell f={lead} cls="block pt-1 pb-6">
        <span className="block label-caps">{lead.label}</span>
        <span className="mt-3 block truncate font-display text-[3.25rem] leading-none font-medium tracking-[-0.035em] figures [&>span]:text-[3.25rem]">
          {lead.value}
        </span>
        {lead.note ? (
          <span className="mt-2.5 block text-[0.8125rem] leading-snug text-muted-foreground">{lead.note}</span>
        ) : null}
      </Cell>
      {rest.length ? (
        <div className="grid border-y" style={{ gridTemplateColumns: `repeat(${rest.length}, minmax(0, 1fr))` }}>
          {rest.map((f, i) => (
            <Cell key={f.key} f={f} cls={cn('block min-w-0 px-4 py-4 first:pl-0', i > 0 && 'border-l')}>
              <span className="block truncate label-caps text-xs">{f.short ?? f.label}</span>
              <span className="mt-1.5 block truncate font-display text-xl font-medium figures [&>span]:text-xl">
                {f.value}
              </span>
            </Cell>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export interface QuickAction {
  key: string;
  href: string;
  icon: LucideIcon;
  label: string;
  primary?: boolean;
}

/** The things done most days, as a row of round icon buttons with a word under each: a phone's shortcuts. */
export function QuickActions({ items, className }: { items: QuickAction[]; className?: string }) {
  if (!items.length) return null;
  return (
    <nav
      aria-label="Shortcuts"
      className={cn('grid gap-2', className)}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map(({ key, href, icon: Icon, label, primary }) => (
        <Link
          key={key}
          href={href}
          className="group flex min-w-0 flex-col items-center gap-2 rounded-xl py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={cn(
              'grid size-14 place-items-center rounded-full transition-transform group-active:scale-95',
              primary ? 'bg-primary text-primary-foreground' : 'border border-rule text-foreground',
            )}
          >
            <Icon aria-hidden className="size-[1.375rem]" strokeWidth={1.6} />
          </span>
          <span className="w-full truncate text-center text-[0.75rem] font-medium text-muted-foreground">{label}</span>
        </Link>
      ))}
    </nav>
  );
}
