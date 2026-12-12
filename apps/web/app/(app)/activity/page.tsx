import { History } from 'lucide-react';
import Link from 'next/link';

import { cn } from 'cn';
import { activity, peopleAt } from '@/server/people';
import { has, requireViewer } from '@/server/session';
import { ActivityList } from '@/components/kanjo/activity-list';
import { plainName } from '@/components/kanjo/format';
import { EmptyState, PageHeader } from '@/components/kanjo/primitives';

const PERIODS = [
  { days: 1, label: 'Today' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
];

/** Everyone's activity at the outlet, from the records: bills, orders, approvals, payments, closes, sign-ins. Owner only. */
export default async function Activity({
  searchParams,
}: {
  searchParams: Promise<{ person?: string; days?: string }>;
}) {
  const v = await requireViewer((v) => has(v, 'owner'));
  const q = await searchParams;
  const days = PERIODS.find((p) => String(p.days) === q.days)?.days ?? 7;
  const members = await peopleAt(v.outlet.id);
  const people = [
    ...new Map(members.map((m) => [m.person_id, plainName(m.people?.display_name ?? 'Someone')])).entries(),
  ];
  const person = people.some(([id]) => id === q.person) ? q.person! : null;
  const rows = await activity(v.outlet.id, v.signedIn.id, person, days);
  const names = new Map(people);
  const href = (p: string | null, d: number) => `/activity?days=${d}${p ? `&person=${p}` : ''}`;
  const chip = (on: boolean) =>
    cn(
      'inline-flex h-9 shrink-0 items-center rounded-md border px-3.5 text-sm font-semibold whitespace-nowrap transition-colors pointer-coarse:h-11',
      on
        ? 'border-brand/40 bg-chip text-chip-foreground'
        : 'border-border bg-transparent text-muted-foreground hover:border-brand/30 hover:text-foreground',
    );

  return (
    <div className="max-w-2xl">
      <PageHeader title="Activity" />
      <nav aria-label="Period" className="mb-3 flex gap-2">
        {PERIODS.map((p) => (
          <Link
            key={p.days}
            href={href(person, p.days)}
            aria-current={p.days === days ? 'true' : undefined}
            className={chip(p.days === days)}
          >
            {p.label}
          </Link>
        ))}
      </nav>
      <nav aria-label="Person" className="-mx-4 mb-5 flex gap-2 overflow-x-auto px-4 pb-1">
        <Link href={href(null, days)} aria-current={!person ? 'true' : undefined} className={chip(!person)}>
          Everyone
        </Link>
        {people.map(([id, name]) => (
          <Link
            key={id}
            href={href(id, days)}
            aria-current={person === id ? 'true' : undefined}
            className={chip(person === id)}
          >
            {name}
          </Link>
        ))}
      </nav>
      {rows.length ? (
        <ActivityList rows={rows} names={names} showWho={!person} />
      ) : (
        <EmptyState icon={History} title="Nothing in this period">
          Pick a longer period, or someone else.
        </EmptyState>
      )}
      {rows.length >= 300 ? (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Showing the latest 300. Pick a shorter period or one person to see more.
        </p>
      ) : null}
    </div>
  );
}
