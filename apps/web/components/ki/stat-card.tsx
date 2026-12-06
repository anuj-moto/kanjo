import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Card } from '@/components/ui/card';

/** The one figure a screen leads with: large, in ink, on a card of its own. Its size, not a colour, makes it lead. */
export function HeroCard({ label, badge, children, foot }: { label: string; badge?: ReactNode; children: ReactNode; foot?: ReactNode }) {
  return (
    <Card className="gap-0 rounded-3xl px-5 pt-5 pb-6">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[0.9375rem] font-semibold text-muted-foreground">{label}</span>
        {badge}
      </div>
      <div className="mt-2">{children}</div>
      {foot ? <div className="mt-3 max-w-prose text-sm text-muted-foreground">{foot}</div> : null}
    </Card>
  );
}

export function StatCard({ label, icon: Icon, children, note, className }: { label: string; icon?: LucideIcon; children: ReactNode; note?: ReactNode; className?: string }) {
  return (
    <Card className={cn('min-w-0 gap-0 p-4 sm:p-5', className)}>
      <div className="flex items-start gap-2 text-[0.8125rem] leading-tight font-medium text-muted-foreground">
        {Icon ? <Icon aria-hidden className="size-4 shrink-0" /> : null}
        <span>{label}</span>
      </div>
      <div className="mt-2">{children}</div>
      {note ? <div className="mt-1.5 text-[0.8125rem] leading-snug text-muted-foreground">{note}</div> : null}
    </Card>
  );
}
