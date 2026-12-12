import Link from 'next/link';
import { ChevronRight, Repeat } from 'lucide-react';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { currentLines, orderTotal, qtyText, type OrderRow } from '@/server/orders';

export const ORDER_STATUS: Record<OrderRow['status'], { tone: Tone; label: string }> = {
  submitted: { tone: 'wait', label: 'With the GM' },
  escalated: { tone: 'wait', label: 'With the owner' },
  approved: { tone: 'ok', label: 'Approved' },
  rejected: { tone: 'stop', label: 'Rejected' },
};

/** "For Thu 29 Oct", or "Every day from Mon 26 Oct" while a standing order runs. */
export const whenLabel = (o: Pick<OrderRow, 'for_date' | 'standing' | 'standing_until'>) =>
  o.standing
    ? o.standing_until
      ? `Every day, ${longDate(o.for_date)} to ${longDate(o.standing_until)}`
      : `Every day from ${longDate(o.for_date)}`
    : `For ${longDate(o.for_date)}`;

/** One order in a list: supplier, day, what's in it and what it should cost. */
export function OrderCard({ o, by, mine, href }: { o: OrderRow; by?: string; mine?: boolean; href?: string }) {
  const lines = currentLines(o);
  const t = orderTotal(lines);
  const s = ORDER_STATUS[o.status];
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-semibold">{o.suppliers?.name ?? 'Supplier'}</span>
          <span className="shrink-0 font-semibold figures">
            {t.total ? <Money kobo={t.total} /> : 'No price'}
            {t.total && !t.complete ? '+' : ''}
          </span>
        </div>
        <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
          {lines.map((l) => `${l.item} ${qtyText(l.qty_milli)}`).join(', ')}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <StatusBadge tone={mine === false ? 'quiet' : s.tone}>{s.label}</StatusBadge>
          {o.standing && o.status === 'approved' ? (
            <StatusBadge tone="info" icon={Repeat}>
              Standing
            </StatusBadge>
          ) : null}
          <span>
            {whenLabel(o)}
            {by ? `, by ${by}` : ''}
          </span>
        </div>
      </div>
      {href ? <ChevronRight aria-hidden className="size-5 shrink-0 self-center text-muted-foreground" /> : null}
    </>
  );
  const cls = 'flex gap-3 rounded-2xl bg-card p-5';
  return href ? (
    <Link href={href} className={`${cls} transition-colors hover:border-foreground/20 hover:bg-accent/40`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
