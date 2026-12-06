import Link from 'next/link';
import { CircleCheck, Plus } from 'lucide-react';
import { personNames } from '@/server/books';
import { headName, listCosts, type CostRow } from '@/server/costs';
import { has, requireViewer } from '@/server/session';
import { clock, dayOf, plainName } from '@/components/ki/format';
import { Money } from '@/components/ki/money';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/ki/primitives';
import { StatusBadge } from '@/components/ki/status';
import { Button } from '@/components/ui/button';
import { DecideCost } from './decide-cost';

const PAID = { bank: 'by bank', cash: 'from the till', accrued: 'still owed' } as const;

/** Costs: the owner's own post at once; the GM's and the accountant's wait here for the owner. Staff never see costs. */
export default async function Costs() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant', 'gm'));
  const isOwner = has(v, 'owner');
  const rows = await listCosts(v.person.id, v.outlet.id);
  const names = await personNames(rows.map((r) => r.proposed_by));
  const who = (p: string) => (p === v.person.id ? 'you' : plainName(names.get(p) ?? 'someone'));
  const waiting = rows.filter((r) => r.status === 'proposed');
  const done = rows.filter((r) => r.status !== 'proposed');
  const row = (r: CostRow) => (
    <div className="flex items-baseline justify-between gap-2">
      <span className="min-w-0">
        <span className="block truncate font-semibold">{r.what}</span>
        <span className="block text-sm text-muted-foreground">{headName(r.head)}, {PAID[r.paid_by]}. By {who(r.proposed_by)}, {dayOf(new Date(r.created_at))} {clock(r.created_at)}.</span>
      </span>
      <Money kobo={r.amount_kobo} className="shrink-0 font-semibold" />
    </div>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader title="Costs"
        subtitle={isOwner ? 'Your costs post at once. The GM’s and the accountant’s wait here for you.' : 'Costs you recorded, and whether the owner approved them.'}
        action={!v.readOnly ? <Button asChild size="sm"><Link href="/record?type=expense"><Plus aria-hidden />New</Link></Button> : undefined} />
      <Section title={isOwner ? 'Waiting for you' : 'Waiting for the owner'} aside={waiting.length ? `${waiting.length}` : undefined}>
        {waiting.length ? (
          <ul className="space-y-2.5">
            {waiting.map((r) => (
              <li key={r.id} className="rounded-xl border bg-card p-4">
                {row(r)}
                {r.head_source === 'claude' ? <p className="mt-1 text-xs text-muted-foreground">Kind suggested by Claude.</p> : null}
                {isOwner && !v.readOnly ? <DecideCost id={r.id} head={r.head} /> : null}
              </li>
            ))}
          </ul>
        ) : <EmptyState icon={CircleCheck} title="Nothing waiting">Costs the GM or the accountant records show here until the owner decides.</EmptyState>}
      </Section>
      {done.length ? (
        <Section title="Recorded">
          <ListCard>
            <ul className="divide-y">
              {done.map((r) => (
                <li key={r.id} className="px-4 py-3.5">
                  {row(r)}
                  <span className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                    {r.status === 'posted' ? <StatusBadge tone="ok">Posted</StatusBadge> : <StatusBadge tone="stop">Rejected</StatusBadge>}
                    {r.self_approved ? <StatusBadge tone="wait">Owner’s own</StatusBadge> : null}
                    {r.note ? <span className="text-muted-foreground">“{r.note}”</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </ListCard>
        </Section>
      ) : null}
    </div>
  );
}
