import Link from 'next/link';
import { Plus, ReceiptText } from 'lucide-react';
import { kobo, sum } from '@kanjo/core';
import { costPhotos, headName, mySpends, ownerIsApprover, repayments } from '@/server/costs';
import { has, requireViewer } from '@/server/session';
import { dayOf, longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { spendStatus } from '@/components/kanjo/spend-status';
import { Button } from '@/components/ui/button';

/** What this person spent for the outlet and handed in: where each one stands, and what is still owed back to them. */
export default async function Spends() {
  const v = await requireViewer((v) => has(v, 'staff', 'gm', 'owner'));
  const [rows, back, noGm] = await Promise.all([
    mySpends(v.person.id, v.outlet.id),
    repayments(v.person.id, v.outlet.id),
    ownerIsApprover(v.outlet.id),
  ]);
  const photos = await costPhotos(
    v.person.id,
    rows.map((r) => r.id),
  );
  const repaid = new Map(back.map((r) => [r.cost_id, r]));
  const owed = rows.filter((r) => r.status === 'posted' && r.owed_to === v.person.id && !repaid.has(r.id));
  const waiting = rows.filter((r) => r.status === 'proposed');

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="My spends"
        action={
          !v.readOnly ? (
            <Button asChild size="sm">
              <Link href="/record?type=spend">
                <Plus aria-hidden />
                Hand in a bill
              </Link>
            </Button>
          ) : undefined
        }
      />
      {rows.length ? (
        <>
          <Section title="Owed to you">
            <ListCard className="px-4">
              <Row
                label="Approved, not yet paid back"
                note={owed.length ? `${owed.length} ${owed.length === 1 ? 'spend' : 'spends'}` : undefined}
              >
                <Money kobo={sum(owed.map((r) => kobo(r.amount_kobo)))} />
              </Row>
              <Row
                label="Waiting for a decision"
                note={waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'spend' : 'spends'}` : undefined}
              >
                <Money kobo={sum(waiting.map((r) => kobo(r.amount_kobo)))} />
              </Row>
            </ListCard>
          </Section>
          <Section title="Handed in">
            <ListCard>
              <ul className="divide-y">
                {rows.map((r) => {
                  const s = spendStatus(r, repaid.get(r.id), noGm);
                  return (
                    <li key={r.id} className="flex gap-4 py-4">
                      <EvidenceImage id={photos.get(r.id)} label="Bill photo" className="size-16 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-semibold">{r.what}</span>
                          <Money kobo={r.amount_kobo} className="shrink-0 font-semibold" />
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {headName(r.head)},{' '}
                          {r.paid_by === 'staff'
                            ? 'from your own money'
                            : r.paid_by === 'cash'
                              ? 'from the cash counter'
                              : r.paid_by === 'bank'
                                ? 'by bank'
                                : 'still owed to the supplier'}
                          .{' '}
                          {r.spent_on
                            ? `Bill dated ${longDate(r.spent_on)}.`
                            : `Handed in ${dayOf(new Date(r.created_at))}.`}
                        </p>
                        <span className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                          <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                          {r.request_id ? (
                            <Link
                              href={`/requests/${r.request_id}`}
                              className="font-medium text-brand underline-offset-4 hover:underline"
                            >
                              From a request
                            </Link>
                          ) : null}
                          {r.note ? <span className="text-muted-foreground">“{r.note}”</span> : null}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </ListCard>
          </Section>
        </>
      ) : (
        <EmptyState
          icon={ReceiptText}
          title="Nothing handed in"
          action={
            !v.readOnly ? (
              <Button asChild>
                <Link href="/record?type=spend">Hand in a bill</Link>
              </Button>
            ) : undefined
          }
        >
          Spent money for the outlet? Take a photo of the bill and hand it in. Once it’s approved, it’s owed back to
          you.
        </EmptyState>
      )}
    </div>
  );
}
