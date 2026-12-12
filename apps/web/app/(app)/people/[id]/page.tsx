import Link from 'next/link';
import { prettyPhone } from '@kanjo/core';
import { notFound } from 'next/navigation';
import { ChevronLeft, Eye, History } from 'lucide-react';
import { viewAs } from '@/app/actions';
import { accountDetail, activity } from '@/server/people';
import { has, mayViewAs, requireViewer, today } from '@/server/session';
import { ActivityList } from '@/components/kanjo/activity-list';
import { Avatar } from '@/components/kanjo/brand';
import { initials, clock, dayOf, longDate, plainName, roleLabel } from '@/components/kanjo/format';
import { PendingButton } from '@/components/kanjo/pending-button';
import { EmptyState, ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { AccessButton, AccessForm, EditAccount, SetPinForm, SignOutAll } from '../forms';

/** One account: the person's details, their roles at each outlet, their sessions, and everything they did. The owner only. */
export default async function Account({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer((v) => has(v, 'owner'));
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await accountDetail(id, v.signedIn.id);
  if (!d) notFound();
  const day = today();
  const live = (m: { active_from: string; active_to: string | null; ended_at: string | null }) =>
    m.active_from <= day &&
    (!m.active_to || m.active_to >= day) &&
    (!m.ended_at || Date.parse(m.ended_at) > Date.now());
  const self = id === v.signedIn.id;
  const name = plainName(d.account.display_name);
  const here = d.places.filter((m) => m.outlet_id === v.outlet.id);
  const on = here.some(live);
  const current = here.find((m) => live(m) && m.role !== 'owner');
  const rows = await activity(v.outlet.id, v.signedIn.id, id, 30, 150);
  const lastSeen = rows.find((r) => r.kind === 'account' && r.title === 'Signed in');
  const editable = !v.readOnly;
  const canViewAs = editable && !self && on && (await mayViewAs(v, id));

  return (
    <div className="max-w-2xl">
      <Link
        href="/people"
        className="mb-3 -ml-1.5 inline-flex h-9 items-center gap-0.5 rounded-md pr-2 pl-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-11"
      >
        <ChevronLeft aria-hidden className="size-4" />
        People
      </Link>
      <div className="mb-6 flex items-center gap-3.5">
        <Avatar text={initials(d.account.display_name)} muted={!on} />
        <PageHeader
          className="mb-0"
          title={`${name}${self ? ' (you)' : ''}`}
          subtitle={
            <span className="flex flex-wrap items-center gap-2">
              {on ? (
                <StatusBadge tone="ok">Has access</StatusBadge>
              ) : (
                <StatusBadge tone="quiet">Switched off</StatusBadge>
              )}
              <span>
                {lastSeen
                  ? `Last signed in ${dayOf(new Date(lastSeen.at))} ${clock(lastSeen.at)}`
                  : 'No sign-in in the last 30 days'}
              </span>
            </span>
          }
        />
      </div>

      <Section title="Details">
        {editable ? (
          <EditAccount
            person={id}
            name={d.account.display_name}
            email={d.account.email ?? ''}
            phone={d.account.phone ?? ''}
          />
        ) : (
          <ListCard className="px-4">
            <Row label="Email">{d.account.email ?? 'Not given'}</Row>
            <Row label="Phone">{d.account.phone ? prettyPhone(d.account.phone) : 'Not given'}</Row>
          </ListCard>
        )}
      </Section>

      <Section title="Sign-in">
        <ListCard className="mb-3 px-4">
          <Row label="Phone number">{d.account.phone ? prettyPhone(d.account.phone) : 'Not given'}</Row>
          <Row
            label="PIN"
            note={
              d.account.locked_until && Date.parse(d.account.locked_until) > Date.now()
                ? `Locked after wrong PINs until ${clock(d.account.locked_until)}`
                : undefined
            }
          >
            {!d.account.has_pin ? (
              <StatusBadge tone="quiet">Not set</StatusBadge>
            ) : d.account.pin_temporary ? (
              <StatusBadge tone="wait">Temporary</StatusBadge>
            ) : (
              <StatusBadge tone="ok">Set {d.account.pin_set_at ? dayOf(d.account.pin_set_at) : ''}</StatusBadge>
            )}
          </Row>
        </ListCard>
        {editable && !self ? (
          <SetPinForm person={id} name={name} hasPhone={!!d.account.phone} />
        ) : self ? (
          <p className="text-sm text-muted-foreground">
            Change your own PIN from{' '}
            <Link href="/account" className="font-semibold text-brand">
              My account
            </Link>
            .
          </p>
        ) : null}
      </Section>

      <Section title="Access">
        <ListCard className="px-4">
          {d.places.map((m) => (
            <Row
              key={`${m.outlet_id}-${m.role}`}
              label={`${roleLabel(m.role, m.duties)} at ${m.outlets?.name ?? 'an outlet'}`}
              note={
                live(m)
                  ? `Since ${longDate(m.active_from)}`
                  : m.ended_at
                    ? `Ended ${dayOf(new Date(m.ended_at))} ${clock(m.ended_at)}${m.end_reason ? `: ${m.end_reason}` : ''}`
                    : 'Ended'
              }
            >
              {live(m) ? <StatusBadge tone="ok">Active</StatusBadge> : <StatusBadge tone="quiet">Ended</StatusBadge>}
            </Row>
          ))}
        </ListCard>
        {editable && !self ? (
          <div className="mt-3 space-y-3">
            <AccessForm
              person={id}
              outlets={d.ownerOutlets.map((o) => ({
                ...o,
                salesSource: v.outlets.find((x) => x.id === o.id)?.salesSource,
              }))}
              current={current ? { outletId: current.outlet_id, role: current.role, duties: current.duties } : null}
            />
            <div className="flex flex-wrap gap-2">
              <AccessButton person={id} name={name} on={on} />
            </div>
          </div>
        ) : null}
      </Section>

      {editable && !self ? (
        <Section title="Sessions">
          <div className="space-y-2">
            <SignOutAll person={id} name={name} />
            {canViewAs ? (
              <form action={viewAs}>
                <input type="hidden" name="personId" value={id} />
                <PendingButton variant="outline" className="w-full">
                  <Eye aria-hidden />
                  See the app as {name} (read only)
                </PendingButton>
              </form>
            ) : null}
          </div>
        </Section>
      ) : null}

      <Section title="Activity" aside="Last 30 days">
        {rows.length ? (
          <ActivityList rows={rows} names={new Map()} showWho={false} />
        ) : (
          <EmptyState icon={History} title="Nothing in the last 30 days">
            What {name} does in the app shows here.
          </EmptyState>
        )}
      </Section>
    </div>
  );
}
