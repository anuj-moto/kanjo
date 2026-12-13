import { CircleCheck } from 'lucide-react';
import { ACCOUNTS, formatRupees } from '@kanjo/core';

import { personNames } from '@/server/books';
import { listAdjustments, type AdjustmentRow } from '@/server/adjustments';
import { select } from '@/server/db';
import { has, requireViewer } from '@/server/session';
import { dayOf, plainName } from '@/components/kanjo/format';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { DecideAdjustment, ProposeAdjustment } from './forms';

const name = (code: string) => ACCOUNTS[code as keyof typeof ACCOUNTS]?.name ?? code;

/** Correcting entries: the accountant proposes with a reason, the owner approves. Nothing in the journal is ever edited. */
export default async function Adjustments() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const isOwner = has(v, 'owner');
  const [rows, suppliers] = await Promise.all([
    listAdjustments(v.person.id, v.outlet.id),
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&order=name`,
    ),
  ]);
  const names = await personNames(rows.map((r) => r.proposed_by));
  const supplier = (id?: string) => suppliers.find((s) => s.id === id)?.name;
  const card = (r: AdjustmentRow, decide: boolean) => (
    <li key={r.id} className="rounded-2xl bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{r.reason}</span>
        {r.status === 'posted' ? (
          <StatusBadge tone="ok">{r.self_approved ? 'Posted, the owner’s own' : 'Posted'}</StatusBadge>
        ) : r.status === 'rejected' ? (
          <StatusBadge tone="stop">Rejected</StatusBadge>
        ) : (
          <StatusBadge tone="wait">With the owner</StatusBadge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        By {r.proposed_by === v.person.id ? 'you' : plainName(names.get(r.proposed_by) ?? 'someone')},{' '}
        {dayOf(new Date(r.created_at))}
        {r.decision_note ? `. “${r.decision_note}”` : ''}
      </p>
      <ul className="mt-2 space-y-0.5 font-mono text-sm">
        {(r.lines ?? []).map((l, i) => (
          <li key={i} className="flex justify-between gap-2">
            <span className="truncate">
              {l.account} {name(l.account)}
              {l.supplier ? `, ${supplier(l.supplier) ?? 'supplier'}` : ''}
            </span>
            <span className="shrink-0">
              {l.debit ? `Dr ${formatRupees(l.debit)}` : `Cr ${formatRupees(l.credit ?? 0)}`}
            </span>
          </li>
        ))}
      </ul>
      {decide ? <DecideAdjustment id={r.id} /> : null}
    </li>
  );
  const waiting = rows.filter((r) => r.status === 'proposed');
  return (
    <div className="max-w-2xl">
      <PageHeader title="Adjustments" />
      {!v.readOnly ? (
        <Section title={isOwner ? 'New adjustment' : 'Propose an adjustment'}>
          <ProposeAdjustment suppliers={suppliers} owner={isOwner} />
        </Section>
      ) : null}
      <Section
        title={isOwner ? 'Waiting for you' : 'Waiting for the owner'}
        aside={waiting.length ? `${waiting.length}` : undefined}
      >
        {waiting.length ? (
          <ul className="space-y-2.5">{waiting.map((r) => card(r, isOwner && !v.readOnly))}</ul>
        ) : (
          <EmptyState icon={CircleCheck} title="Nothing waiting">
            Proposed adjustments wait here for the owner.
          </EmptyState>
        )}
      </Section>
      {rows.some((r) => r.status !== 'proposed') ? (
        <Section title="Decided">
          <ul className="space-y-2.5">{rows.filter((r) => r.status !== 'proposed').map((r) => card(r, false))}</ul>
        </Section>
      ) : null}
    </div>
  );
}
