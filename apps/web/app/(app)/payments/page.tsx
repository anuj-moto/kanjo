import { Fold } from '@/components/kanjo/fold';
import { Banknote, CalendarClock, Wallet } from 'lucide-react';
import { formatRupees } from '@kanjo/core';
import { personNames } from '@/server/books';
import { dues, paymentHistory, type DueRow } from '@/server/payments';
import { has, requireViewer, today } from '@/server/session';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatCard } from '@/components/kanjo/stat-card';
import { SummaryCard } from '@/components/kanjo/summary-card';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { AdvanceButton, UseAdvance } from './advances';
import { DueDateButton, PayButton } from './pay-panel';
import { select } from '@/server/db';

const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function dueState(d: DueRow, day: string): { tone: Tone; label: string } {
  if (!d.due_date) return { tone: 'quiet', label: 'No due date' };
  if (d.due_date < day) return { tone: 'stop', label: `Overdue since ${longDate(d.due_date)}` };
  if (d.due_date === day) return { tone: 'stop', label: 'Due today' };
  if (d.due_date === addDays(day, 1)) return { tone: 'wait', label: 'Due tomorrow' };
  return { tone: 'info', label: `Due ${longDate(d.due_date)}` };
}

/** What the business owes on its credit bills, and when. The owner pays; the GM and the accountant see it, and the GM sets due dates. */
export default async function Payments() {
  const v = await requireViewer((v) => has(v, 'owner', 'gm', 'accountant'));
  const isOwner = has(v, 'owner');
  const canSetDue = has(v, 'gm', 'owner') && !v.readOnly;
  const day = today();
  const [all, paid, suppliers] = await Promise.all([
    dues(v.person.id, v.outlet.id),
    paymentHistory(v.person.id, v.outlet.id),
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&active=is.true&order=name`,
    ),
  ]);
  const advances = paid
    .filter((p) => p.advance)
    .map((p) => ({ ...p, left: p.amount_kobo - p.allocations.reduce((t, a) => t + a.amount_kobo, 0) }))
    .filter((p) => p.left > 0);
  const open = all.filter((d) => d.outstanding > 0);
  const names = await personNames(paid.map((p) => p.created_by));
  const overdue = open.filter((d) => d.due_date && d.due_date <= day).reduce((t, d) => t + d.outstanding, 0);
  const week = open
    .filter((d) => d.due_date && d.due_date > day && d.due_date <= addDays(day, 7))
    .reduce((t, d) => t + d.outstanding, 0);
  const owed = open.reduce((t, d) => t + d.outstanding, 0);
  const billLabel = (id: number) => all.find((d) => d.document_id === id)?.invoice_no ?? `bill ${id}`;

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Payments"
        action={isOwner && !v.readOnly ? <AdvanceButton suppliers={suppliers} /> : undefined}
      />

      <SummaryCard
        className="md:hidden"
        lead={{
          key: 'owed',
          label: 'Owed on credit bills',
          value: <Money kobo={owed} variant="stat" />,
          note: 'Bills received through the app',
        }}
        rest={[
          {
            key: 'overdue',
            label: 'Due now or overdue',
            value: <Money kobo={overdue} className={overdue ? 'text-destructive' : undefined} />,
          },
          { key: 'week', label: 'Due in 7 days', value: <Money kobo={week} /> },
        ]}
      />
      <div className="hidden grid-cols-2 gap-3 md:grid">
        <StatCard label="Due now or overdue" icon={Banknote} note={overdue ? 'Pay these first' : 'Nothing overdue'}>
          <Money kobo={overdue} variant="stat" className={overdue ? 'text-destructive' : undefined} />
        </StatCard>
        <StatCard label="Due in the next 7 days" icon={CalendarClock}>
          <Money kobo={week} variant="stat" />
        </StatCard>
        <StatCard
          label="Owed on credit bills"
          icon={Wallet}
          className="col-span-2"
          note="Bills received through the app. Opening balances and older bills are on Suppliers."
        >
          <Money kobo={owed} variant="stat" />
        </StatCard>
      </div>

      <Section title="To pay" aside={open.length ? `${open.length}` : undefined}>
        {open.length ? (
          <ul className="space-y-2.5">
            <Fold show={8} noun={['bill', 'bills']}>
              {open.map((d) => {
                const s = dueState(d, day);
                const sameSupplier = open
                  .filter((x) => x.supplier_id === d.supplier_id)
                  .map((x) => ({
                    documentId: x.document_id,
                    invoiceNo: x.invoice_no,
                    outstanding: x.outstanding,
                    dueLabel: ((l) => l.charAt(0).toLowerCase() + l.slice(1))(dueState(x, day).label),
                  }));
                return (
                  <li key={d.document_id} className="rounded-2xl bg-card p-5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-semibold">
                        {d.supplierName}
                        {d.invoice_no ? ` ${d.invoice_no}` : ''}
                      </span>
                      <Money kobo={d.outstanding} className="shrink-0 font-semibold" />
                    </div>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      Received {longDate(d.business_date)}
                      {d.paid_kobo ? `, ${formatRupees(d.paid_kobo)} of ${formatRupees(d.amount_kobo)} paid` : ''}
                      {d.due_set_by ? '' : d.due_date ? ', due by the supplier’s terms' : ''}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                      <span className="flex gap-2">
                        {canSetDue ? (
                          <DueDateButton
                            documentId={d.document_id}
                            current={d.due_date}
                            min={d.business_date}
                            label={`${d.supplierName}${d.invoice_no ? ` ${d.invoice_no}` : ''}`}
                          />
                        ) : null}
                        {isOwner && !v.readOnly ? (
                          <PayButton
                            supplierId={d.supplier_id}
                            supplierName={d.supplierName}
                            bills={sameSupplier}
                            focus={d.document_id}
                          />
                        ) : null}
                      </span>
                    </div>
                  </li>
                );
              })}
            </Fold>
          </ul>
        ) : (
          <EmptyState icon={Wallet} title="Nothing to pay">
            Credit bills show here once they are in the books.
          </EmptyState>
        )}
      </Section>

      {advances.length ? (
        <Section title="Advances not yet used" aside={`${advances.length}`}>
          <ul className="space-y-2.5">
            {advances.map((a) => (
              <li key={a.id} className="rounded-2xl bg-card p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">
                    {suppliers.find((s) => s.id === a.supplier_id)?.name ?? 'Supplier'}
                  </span>
                  <span className="font-semibold">
                    <Money kobo={a.left} /> left
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  Advance of {formatRupees(a.amount_kobo)}, {a.invoice_no}, {longDate(a.business_date)}.
                </p>
                {isOwner && !v.readOnly ? (
                  <UseAdvance
                    advanceId={a.id}
                    left={a.left}
                    bills={open
                      .filter((d) => d.supplier_id === a.supplier_id)
                      .map((d) => ({ documentId: d.document_id, invoiceNo: d.invoice_no, outstanding: d.outstanding }))}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {paid.length ? (
        <Section title="Paid">
          <ListCard>
            <ul className="divide-y">
              <Fold show={8} noun={['payment', 'payments']} className="px-5">
                {paid.map((p) => {
                  const supplier = all.find((d) => d.supplier_id === p.supplier_id)?.supplierName ?? 'Supplier';
                  return (
                    <li key={p.id} className="flex items-start gap-3 px-4 py-3.5">
                      {p.proof ? (
                        <EvidenceImage id={p.proof} label="Payment screenshot" className="size-14 shrink-0" />
                      ) : (
                        <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-muted text-center text-xs leading-tight text-muted-foreground">
                          Cleared by hand
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-semibold">{supplier}</span>
                          <Money kobo={p.amount_kobo} className="shrink-0 font-semibold" />
                        </span>
                        <span className="block text-sm text-muted-foreground">
                          {p.advance ? 'Advance, ' : ''}
                          {p.method === 'cash' ? 'cash' : 'bank transfer'}, {p.invoice_no}.
                          {p.allocations.length
                            ? ` For ${p.allocations.map((a) => billLabel(a.bill_id)).join(', ')}.`
                            : ' Not yet set against a bill.'}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          By {p.created_by === v.person.id ? 'you' : plainName(names.get(p.created_by) ?? 'Owner')},{' '}
                          {dayOf(new Date(p.submitted_at))} {clock(p.submitted_at)}
                        </span>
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
