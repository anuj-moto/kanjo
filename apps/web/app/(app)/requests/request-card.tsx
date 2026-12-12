import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { KIND_LABEL, type RequestRow } from '@/server/requests';

export const REQUEST_STATUS: Record<RequestRow['status'], { tone: Tone; label: string }> = {
  submitted: { tone: 'wait', label: 'With the GM' },
  escalated: { tone: 'wait', label: 'With the owner' },
  approved: { tone: 'ok', label: 'Approved' },
  rejected: { tone: 'stop', label: 'Rejected' },
  done: { tone: 'quiet', label: 'Done' },
};

export function RequestCard({ r, by, mine }: { r: RequestRow; by?: string; mine?: boolean }) {
  const s = REQUEST_STATUS[r.status];
  return (
    <Link
      href={`/requests/${r.id}`}
      className="flex gap-3 rounded-2xl bg-card p-3.5 transition-colors hover:border-foreground/20 hover:bg-accent/40"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-semibold">{r.title}</span>
          {r.estimate_kobo ? <Money kobo={r.estimate_kobo} className="shrink-0 font-semibold" /> : null}
        </div>
        {r.details ? <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{r.details}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <StatusBadge tone={mine === false ? 'quiet' : s.tone}>{s.label}</StatusBadge>
          <span>
            {KIND_LABEL[r.kind]}
            {r.needed_by ? `, needed by ${longDate(r.needed_by)}` : ''}
            {by ? `, by ${by}` : ''}
          </span>
        </div>
      </div>
      <ChevronRight aria-hidden className="size-5 shrink-0 self-center text-muted-foreground" />
    </Link>
  );
}
