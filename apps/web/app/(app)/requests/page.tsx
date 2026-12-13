import Link from 'next/link';
import { CircleCheck, MessageSquare, Plus } from 'lucide-react';
import { personNames } from '@/server/books';
import { listRequests, type RequestRow } from '@/server/requests';
import { has, requireViewer } from '@/server/session';
import { plainName } from '@/components/kanjo/format';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { Button } from '@/components/ui/button';
import { RequestCard } from './request-card';

export default async function Requests() {
  const v = await requireViewer((v) => has(v, 'staff', 'gm', 'owner', 'accountant'));
  const isOwner = has(v, 'owner');
  const isGm = has(v, 'gm') && !isOwner;
  const manager = has(v, 'gm', 'owner', 'accountant');
  const rows = await listRequests(v.person.id, v.outlet.id);
  const names = await personNames(rows.map((r) => r.created_by));
  const who = (id: string) => (id === v.person.id ? 'you' : plainName(names.get(id) ?? 'someone'));

  const mine = rows.filter((r) =>
    isOwner ? r.status === 'escalated' : isGm ? r.status === 'submitted' && r.created_by !== v.person.id : false,
  );
  const waiting = rows.filter((r) => (r.status === 'submitted' || r.status === 'escalated') && !mine.includes(r));
  const approved = rows.filter((r) => r.status === 'approved');
  const closed = rows.filter((r) => r.status === 'done' || r.status === 'rejected').slice(0, 15);
  const list = (items: RequestRow[], own: boolean) => (
    <ul className="space-y-2.5">
      {items.map((r) => (
        <li key={r.id}>
          <RequestCard r={r} by={who(r.created_by)} mine={own} />
        </li>
      ))}
    </ul>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Requests"
        action={
          has(v, 'staff', 'gm', 'owner') && !v.readOnly ? (
            <Button asChild size="sm">
              <Link href="/record?type=request">
                <Plus aria-hidden />
                New
              </Link>
            </Button>
          ) : undefined
        }
      />
      {isOwner || isGm ? (
        <Section title="Waiting for you" aside={mine.length ? `${mine.length}` : undefined}>
          {mine.length ? (
            list(mine, true)
          ) : (
            <EmptyState icon={CircleCheck} title="Nothing waiting">
              New requests show here for you to decide.
            </EmptyState>
          )}
        </Section>
      ) : null}
      {waiting.length ? (
        <Section
          title={isOwner ? 'With the GM' : isGm ? 'With the owner' : 'Waiting for a decision'}
          aside={`${waiting.length}`}
        >
          {list(waiting, !manager || isOwner)}
        </Section>
      ) : null}
      {approved.length ? (
        <Section title="Approved, not done yet" aside={`${approved.length}`}>
          {list(approved, true)}
        </Section>
      ) : null}
      {closed.length ? <Section title="Done or rejected">{list(closed, false)}</Section> : null}
      {!rows.length && !(isOwner || isGm) ? (
        <EmptyState icon={MessageSquare} title="No requests yet">
          Ask for gas, cleaning supplies or a repair from Record.
        </EmptyState>
      ) : null}
    </div>
  );
}
