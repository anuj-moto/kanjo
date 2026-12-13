import Link from 'next/link';
import { ChevronRight, Users } from 'lucide-react';
import { peopleAt, type PersonRow } from '@/server/people';
import { has, requireViewer, today } from '@/server/session';
import { initials, clock, dayOf, plainName, roleLabel } from '@/components/kanjo/format';
import { Avatar } from '@/components/kanjo/brand';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Badge } from '@/components/ui/badge';
import { AccessButton, AddPerson, DutySwitches } from './forms';

/** Who works at the outlet, in what role, and the switch that ends someone's access the same minute. The owner only. */
export default async function People() {
  const v = await requireViewer((v) => has(v, 'owner'));
  const rows = await peopleAt(v.outlet.id);
  const day = today();
  const live = (r: PersonRow) =>
    r.active_from <= day &&
    (!r.active_to || r.active_to >= day) &&
    (!r.ended_at || Date.parse(r.ended_at) > Date.now());
  const byPerson = new Map<string, PersonRow[]>();
  for (const r of rows) byPerson.set(r.person_id, [...(byPerson.get(r.person_id) ?? []), r]);
  const people = [...byPerson.entries()].map(([id, ms]) => ({
    id,
    name: plainName(ms[0]!.people?.display_name ?? 'Someone'),
    ms,
    on: ms.some(live),
  }));
  const card = (p: (typeof people)[number]) => {
    const ended = p.ms.find((m) => m.ended_at);
    const isOwner = p.ms.some((m) => m.role === 'owner');
    const staff = p.ms.find((m) => m.role === 'staff' && live(m));
    return (
      <li key={p.id} className="rounded-2xl bg-card p-5">
        <div className="flex items-center gap-3">
          <Avatar text={initials(p.name)} muted={!p.on} />
          <Link href={`/people/${p.id}`} className="min-w-0 flex-1">
            <div className="flex items-center gap-1 truncate font-semibold text-brand">
              {p.name}
              {p.id === v.signedIn.id ? ' (you)' : ''}
              <ChevronRight aria-hidden className="size-4" />
            </div>
            {p.ms[0]?.people?.email ? (
              <div className="truncate text-sm text-muted-foreground">{p.ms[0].people.email}</div>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-1.5">
              {p.ms.map((m) =>
                live(m) ? (
                  <Badge key={m.role} variant="secondary">
                    {roleLabel(m.role, m.duties)}
                  </Badge>
                ) : (
                  <StatusBadge key={m.role} tone="quiet">
                    {roleLabel(m.role, m.duties)}
                  </StatusBadge>
                ),
              )}
            </div>
          </Link>
          {!isOwner && !v.readOnly ? <AccessButton person={p.id} name={p.name} on={p.on} /> : null}
        </div>
        {!p.on && ended ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Switched off {dayOf(new Date(ended.ended_at!))} {clock(ended.ended_at!)}
            {ended.end_reason ? `: ${ended.end_reason}` : ''}
          </p>
        ) : null}
        {staff && !v.readOnly ? (
          <DutySwitches person={p.id} duties={staff.duties} salesSource={v.outlet.salesSource} />
        ) : null}
      </li>
    );
  };
  const on = people.filter((p) => p.on),
    off = people.filter((p) => !p.on);
  return (
    <div className="max-w-2xl">
      <PageHeader title="People" action={!v.readOnly ? <AddPerson salesSource={v.outlet.salesSource} /> : undefined} />
      <Section title="Working here" aside={`${on.length}`}>
        {on.length ? <ul className="space-y-2.5">{on.map(card)}</ul> : <EmptyState icon={Users} title="Nobody yet" />}
      </Section>
      {off.length ? (
        <Section title="Switched off" aside={`${off.length}`}>
          <ul className="space-y-2.5">{off.map(card)}</ul>
        </Section>
      ) : null}
    </div>
  );
}
