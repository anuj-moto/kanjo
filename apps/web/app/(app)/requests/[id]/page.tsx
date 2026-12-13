import { notFound } from 'next/navigation';
import { personNames } from '@/server/books';
import { KIND_LABEL, requestDetail } from '@/server/requests';
import { has, requireViewer } from '@/server/session';
import { activePolicy } from '@/server/policy';
import { ownerIsApprover } from '@/server/costs';
import { select } from '@/server/db';
import { spendStatus } from '@/components/kanjo/spend-status';
import type { Kobo } from '@kanjo/core';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { Notice } from '@/components/kanjo/notice';
import { StatusBadge } from '@/components/kanjo/status';
import { REQUEST_STATUS } from '../request-card';
import { RequestPanel } from './request-panel';

const when = (at: string) => `${dayOf(new Date(at))} ${clock(at)}`;

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer((v) => has(v, 'staff', 'gm', 'owner', 'accountant'));
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const r = await requestDetail(v.person.id, Number(id));
  if (!r || r.outlet_id !== v.outlet.id) notFound();
  const [names, policy, noGm, [spent]] = await Promise.all([
    personNames([r.created_by, r.escalated_by, r.decided_by, r.done_by]),
    activePolicy(v.outlet.id),
    ownerIsApprover(v.outlet.id),
    // What it cost, once marked done: shown to whoever can see the request.
    select<{
      id: number;
      amount_kobo: number;
      status: 'proposed' | 'posted' | 'rejected';
      waits_for: 'gm' | 'owner';
      paid_by: string;
    }>('service', `costs?select=id,amount_kobo,status,waits_for,paid_by&request_id=eq.${r.id}`),
  ]);
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));

  // Same rules as orders: the GM decides staff requests or sends them on; the owner decides anything; nobody their own.
  const isOwner = has(v, 'owner');
  const isGm = has(v, 'gm');
  const self = r.created_by === v.signedIn.id;
  const open = r.status === 'submitted' || r.status === 'escalated';
  let choices: ('approve' | 'escalate' | 'reject' | 'done')[] = [];
  let blocked: string | null = null;
  // At or above the major amount the GM only sends it on, with a note, or rejects it.
  const [back] = spent
    ? await select<{ paid_from: 'cash' | 'bank' }>(
        'service',
        `staff_repayments?select=paid_from&cost_id=eq.${spent.id}`,
      )
    : [];
  const spentStatus = spent ? spendStatus(spent, back, noGm) : null;
  const majorOnly = !isOwner && isGm && (r.estimate_kobo ?? 0) >= policy.majorAmount;
  if (v.readOnly) blocked = 'You are viewing as someone else, so nothing can be changed.';
  else if (open) {
    if (!(isOwner || isGm))
      blocked = r.status === 'escalated' || noGm ? 'Waiting for the owner.' : 'Waiting for the GM.';
    else if (r.status === 'escalated' && !isOwner)
      blocked = 'The GM sent this on to the owner. Only the owner decides it.';
    else if (self && !isOwner) blocked = 'You asked for this, so the owner decides it.';
    else
      choices = isOwner
        ? ['approve', 'reject']
        : majorOnly
          ? ['escalate', 'reject']
          : ['approve', 'escalate', 'reject'];
  } else if (r.status === 'approved' && (self || isOwner || isGm)) choices = ['done'];
  const s = REQUEST_STATUS[r.status];

  return (
    <div className="max-w-2xl">
      <PageHeader
        back={{ href: '/requests', label: 'Requests' }}
        title={r.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
            <span>
              {KIND_LABEL[r.kind]}. Asked by {who(r.created_by)}, {when(r.created_at)}.
            </span>
          </span>
        }
      />
      {r.self_approved ? (
        <Notice tone="wait" className="mb-4">
          The owner&apos;s own request, marked self-approved for the accountant.
        </Notice>
      ) : null}
      <Section title="What’s needed">
        <ListCard className="px-4">
          {r.details ? <p className="border-b py-3.5 whitespace-pre-line">{r.details}</p> : null}
          <Row label="Rough cost">{r.estimate_kobo ? <Money kobo={r.estimate_kobo} /> : 'Not given'}</Row>
          <Row label="Needed by">{r.needed_by ? longDate(r.needed_by) : 'No date given'}</Row>
        </ListCard>
      </Section>
      {r.note ? (
        <Section title="Note">
          <p className="rounded-xl bg-card px-4 py-3">{r.note}</p>
        </Section>
      ) : null}
      {choices.length || blocked ? (
        <Section title="What to do">
          <RequestPanel
            id={r.id}
            choices={choices}
            blocked={blocked}
            majorOnly={majorOnly && open}
            limits={{ major: policy.majorAmount, estimate: r.estimate_kobo as Kobo | null, owner: isOwner }}
          />
        </Section>
      ) : null}
      <Section title="History">
        <ListCard className="px-4">
          <Row label="Asked" note={`by ${who(r.created_by)}, ${when(r.created_at)}`}>
            {KIND_LABEL[r.kind]}
          </Row>
          {r.escalated_at ? (
            <Row label="Sent to the owner" note={`by ${who(r.escalated_by)}, ${when(r.escalated_at)}`}>
              {r.escalated_by === r.created_by ? 'Asked by the GM' : ''}
            </Row>
          ) : null}
          {r.decided_at ? (
            <Row
              label={r.status === 'rejected' ? 'Rejected' : 'Approved'}
              note={`by ${who(r.decided_by)}, ${when(r.decided_at)}`}
            >
              {r.self_approved ? <StatusBadge tone="wait">Self-approved</StatusBadge> : ''}
            </Row>
          ) : null}
          {r.done_at ? (
            <Row label="Done" note={`by ${who(r.done_by)}, ${when(r.done_at)}`}>
              {spent ? <Money kobo={spent.amount_kobo} /> : 'Nothing spent'}
            </Row>
          ) : null}
          {spent ? (
            <Row
              label="Its cost"
              note={
                r.estimate_kobo ? (
                  <>
                    Estimate <Money kobo={r.estimate_kobo} />
                  </>
                ) : undefined
              }
            >
              <StatusBadge tone={spentStatus!.tone}>{spentStatus!.label}</StatusBadge>
            </Row>
          ) : null}
        </ListCard>
      </Section>
    </div>
  );
}
