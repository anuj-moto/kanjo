import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import { CircleCheck, Plus } from 'lucide-react';
import { formatRupees, kobo, sum } from '@kanjo/core';
import { personNames } from '@/server/books';
import { costPhotos, headName, listCosts, ownerIsApprover, repayments, type CostRow } from '@/server/costs';
import { activePolicy } from '@/server/policy';
import { has, requireViewer } from '@/server/session';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { Notice } from '@/components/kanjo/notice';
import { spendStatus } from '@/components/kanjo/spend-status';
import { Button } from '@/components/ui/button';
import { DecideCost } from './decide-cost';
import { Repay } from './repay';

const PAID = {
  bank: 'by bank',
  cash: 'from the cash counter',
  accrued: 'still owed to the supplier',
  staff: 'from their own money',
} as const;
const SOURCE = { typed: null, staff: 'Spend handed in', request: 'From a request' } as const;

/**
 * Costs: typed ones, spends staff hand in with a photo, and what approved requests cost. Each waits for whoever decides
 * it (the GM below the major amount, else the owner; the owner where there is no GM), and spends owed to staff are paid
 * back from here. The GM sees spends and request costs; the owner and the accountant see everything.
 */
export default async function Costs() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant', 'gm'));
  const isOwner = has(v, 'owner'),
    isGm = has(v, 'gm') && !isOwner;
  const [rows, back, noGm, policy] = await Promise.all([
    listCosts(v.person.id, v.outlet.id),
    repayments(v.person.id, v.outlet.id),
    ownerIsApprover(v.outlet.id),
    activePolicy(v.outlet.id),
  ]);
  const [names, photos] = await Promise.all([
    personNames(rows.flatMap((r) => [r.proposed_by, r.owed_to, r.forwarded_by])),
    costPhotos(
      v.person.id,
      rows.map((r) => r.id),
    ),
  ]);
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));
  const repaid = new Map(back.map((r) => [r.cost_id, r]));
  const major = policy.majorAmount;

  const proposed = rows.filter((r) => r.status === 'proposed');
  const forMe = (r: CostRow) =>
    !v.readOnly &&
    (isOwner
      ? r.waits_for === 'owner' || noGm || r.waits_for === 'gm'
      : isGm && r.waits_for === 'gm' && r.proposed_by !== v.person.id);
  const mine = proposed.filter((r) => (isOwner ? r.waits_for === 'owner' || noGm : forMe(r)));
  const others = proposed.filter((r) => !mine.includes(r));
  const owed = rows.filter((r) => r.status === 'posted' && r.paid_by === 'staff' && !repaid.has(r.id));
  const done = rows.filter((r) => r.status !== 'proposed');

  const row = (r: CostRow) => (
    <div className="flex gap-4">
      {r.source !== 'typed' ? (
        <EvidenceImage id={photos.get(r.id)} label="Bill photo" className="size-16 shrink-0" />
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-semibold">{r.what}</span>
          <Money kobo={r.amount_kobo} className="shrink-0 font-semibold" />
        </div>
        <span className="block text-sm text-muted-foreground">
          {headName(r.head)}, {PAID[r.paid_by]}. {r.source === 'staff' ? 'Handed in by' : 'By'} {who(r.proposed_by)},{' '}
          {dayOf(new Date(r.created_at))} {clock(r.created_at)}.
          {r.spent_on ? ` Bill dated ${longDate(r.spent_on)}.` : ''}
        </span>
        {SOURCE[r.source] || r.forwarded_by ? (
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            {r.request_id ? (
              <Link
                href={`/requests/${r.request_id}`}
                className="font-medium text-brand underline-offset-4 hover:underline"
              >
                {SOURCE.request}
              </Link>
            ) : SOURCE[r.source] ? (
              <span className="text-muted-foreground">{SOURCE[r.source]}</span>
            ) : null}
            {r.forwarded_by ? <span className="text-muted-foreground">Sent on by {who(r.forwarded_by)}</span> : null}
          </span>
        ) : null}
      </div>
    </div>
  );

  const decide = (r: CostRow) => {
    if (!forMe(r)) return null;
    if (isOwner) return <DecideCost id={r.id} head={r.head} />;
    const big = r.amount_kobo >= major;
    return (
      <DecideCost
        id={r.id}
        head={r.head}
        canApprove={!big}
        canForward
        majorNote={
          big ? `At ${formatRupees(major)} or more the owner decides. Send it on with a note, or reject it.` : undefined
        }
      />
    );
  };
  const card = (r: CostRow) => (
    <li key={r.id} className="rounded-2xl bg-card p-5">
      {row(r)}
      {r.looks_like ? (
        <Notice tone="wait" className="mt-3">
          Same amount and bill date as another spend from {who(r.proposed_by)}. Check it isn’t the same bill twice.
        </Notice>
      ) : null}
      {r.note ? <p className="mt-2 text-sm text-muted-foreground">“{r.note}”</p> : null}
      {r.head_source === 'claude' ? (
        <p className="mt-1 text-xs text-muted-foreground">Kind suggested by Claude.</p>
      ) : null}
      {decide(r)}
    </li>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Costs"
        action={
          !v.readOnly ? (
            <Button asChild size="sm">
              <Link href={isGm ? '/record?type=spend' : '/record?type=expense'}>
                <Plus aria-hidden />
                New
              </Link>
            </Button>
          ) : undefined
        }
      />
      <Section title="Waiting for you" aside={mine.length ? `${mine.length}` : undefined}>
        {mine.length ? (
          <ul className="space-y-2.5">{mine.map(card)}</ul>
        ) : (
          <EmptyState icon={CircleCheck} title="Nothing waiting">
            {isOwner
              ? 'Costs and spends sent up to you show here until you decide them.'
              : 'Spends the team hands in show here until they’re decided.'}
          </EmptyState>
        )}
      </Section>
      {others.length ? (
        <Section title={isOwner ? 'Waiting for the GM' : 'Waiting for the owner'} aside={`${others.length}`}>
          <ul className="space-y-2.5">{others.map(card)}</ul>
        </Section>
      ) : null}
      {owed.length ? (
        <Section title="Owed to staff" aside={formatRupees(sum(owed.map((r) => kobo(r.amount_kobo))))}>
          <ul className="space-y-2.5">
            {owed.map((r) => (
              <li key={r.id} className="rounded-2xl bg-card p-5">
                {row(r)}
                <p className="mt-2 text-sm font-medium">Owed to {who(r.owed_to)}.</p>
                {!v.readOnly && (isOwner || isGm) ? <Repay id={r.id} bank={isOwner} /> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {done.length ? (
        <Section title="Recorded">
          <ListCard>
            <ul className="divide-y px-5">
              <Fold show={8}>
                {done.map((r) => {
                  const s =
                    r.source === 'typed'
                      ? r.status === 'posted'
                        ? { tone: 'ok' as const, label: 'Posted' }
                        : { tone: 'stop' as const, label: 'Rejected' }
                      : spendStatus(r, repaid.get(r.id));
                  return (
                    <li key={r.id} className="py-3.5">
                      {row(r)}
                      <span className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                        <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                        {r.self_approved ? (
                          <StatusBadge tone="wait">
                            {r.source === 'request' ? 'Posted when marked done' : 'Owner’s own'}
                          </StatusBadge>
                        ) : null}
                        {r.note ? <span className="text-muted-foreground">“{r.note}”</span> : null}
                      </span>
                    </li>
                  );
                })}
              </Fold>
            </ul>
          </ListCard>
        </Section>
      ) : null}
    </div>
  );
}
