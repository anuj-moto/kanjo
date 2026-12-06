import type { ReactNode } from 'react';
import { cn } from 'cn';
import { Lockup } from '../brand';

/** The ledger motif: a few rows closing on the accountant's single-over, double-under total, the one touch of green. */
function Ledger() {
  return (
    <div aria-hidden className="w-full max-w-sm">
      {['62%', '48%', '70%', '38%', '56%'].map((w, i) => (
        <div key={i} className="flex h-11 items-center justify-between border-b border-border">
          <span className="h-2 rounded-full bg-foreground/10" style={{ width: w }} />
          <span className="h-2 w-16 rounded-full bg-foreground/15" />
        </div>
      ))}
      <div className="flex h-14 items-center justify-end">
        <span className="border-t border-b-[3px] border-double border-primary px-1 py-1.5 text-[1.375rem] font-semibold tracking-[-0.02em] text-primary">Balanced</span>
      </div>
    </div>
  );
}

/**
 * The frame for signing in and the screens around it: a calm white page, the wordmark at the top, the form beneath.
 * A wide screen adds a soft grey panel beside it with the headline, the ledger and a line under them (`note`).
 */
export function AuthShell({
  children, footer, className, headline = 'Every rupee in its place.', note = 'Bills, orders, the day’s close and the books, checked as they happen.',
}: { children: ReactNode; footer?: ReactNode; className?: string; headline?: ReactNode; note?: ReactNode }) {
  return (
    <div className="min-h-dvh bg-card lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col justify-between border-r bg-background p-12 lg:flex">
        <Lockup size="md" />
        <div className="space-y-10">
          <p className="font-display-soft max-w-md text-[3rem] leading-[1.02] font-semibold text-foreground">{headline}</p>
          <Ledger />
        </div>
        <p className="text-sm text-muted-foreground">{note}</p>
      </aside>

      <main className="flex min-h-dvh flex-col px-6 pt-[calc(env(safe-area-inset-top)+2.5rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)] sm:px-10 lg:justify-center lg:py-16">
        <div className="mx-auto mb-10 w-full max-w-sm lg:hidden"><Lockup size="md" className="animate-rise" /></div>
        <div className={cn('mx-auto w-full max-w-sm animate-rise', className)}>{children}</div>
        {footer ? <div className="mx-auto mt-auto w-full max-w-sm pt-10 lg:mt-12">{footer}</div> : null}
      </main>
    </div>
  );
}
