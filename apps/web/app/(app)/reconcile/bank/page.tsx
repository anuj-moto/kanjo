import { Fold } from '@/components/kanjo/fold';
import { CircleCheck } from 'lucide-react';
import { bankView } from '@/server/accountant';
import { has, requireViewer, today } from '@/server/session';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { BankBalanceForm, LineActions, StatementPaste } from '../forms';
import { MoneyInMatch } from '../money-in';
import { unmatchedMoneyIn } from '@/server/money-in';
import { ReconcileTabs } from '../tabs';

/** The bank against the books: the balance the accountant reads off the bank each week, and the statement lines. */
export default async function Bank() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const [b, incoming] = await Promise.all([
    bankView(v.person.id, v.outlet.id),
    unmatchedMoneyIn(v.person.id, v.outlet.id),
  ]);
  const can = !v.readOnly;
  const payments = b.uncleared.map((p) => ({
    id: p.id,
    amount: p.amount_kobo,
    label: `${p.suppliers?.name ?? 'Supplier'} ${p.invoice_no ?? ''}`.trim(),
  }));
  const used = (l: (typeof b.lines)[number]) =>
    !!(l.payment_clearances || l.statement_line_notes || l.settlements || l.platform_payouts);
  const open = b.lines.filter((l) => !used(l));
  const done = b.lines.filter(used);
  const PLATFORM: Record<string, string> = { swiggy: 'Swiggy', zomato: 'Zomato', district: 'District' };
  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile/bank" />
      <ListCard className="mb-5 px-4">
        <Row label="Bank in the books today" note="Account 1020">
          <Money kobo={b.book} />
        </Row>
        <Row label="Supplier payments not yet on a statement" note={`${b.clearedCount} cleared so far`}>
          <Money kobo={b.uncleared.reduce((t, p) => t + p.amount_kobo, 0)} />
        </Row>
      </ListCard>

      <Section title="Bank balance">
        {can ? <BankBalanceForm today={today()} /> : null}
        {b.balances.length ? (
          <ListCard className="mt-3 px-4">
            {b.balances.map((x) => (
              <Row
                key={x.id}
                label={longDate(x.as_of)}
                note={
                  x.balance_kobo === x.book_kobo ? (
                    'Agrees with the books'
                  ) : (
                    <>
                      Books said <Money kobo={x.book_kobo} />
                      {x.note ? `. ${x.note}` : ''}
                    </>
                  )
                }
              >
                <span className="flex flex-col items-end gap-1">
                  <Money kobo={x.balance_kobo} />
                  {x.balance_kobo === x.book_kobo ? (
                    <StatusBadge tone="ok">Agrees</StatusBadge>
                  ) : (
                    <StatusBadge tone="stop">Differs</StatusBadge>
                  )}
                </span>
              </Row>
            ))}
          </ListCard>
        ) : null}
      </Section>

      <Section title="Statement lines" aside={open.length ? `${open.length} to account for` : undefined}>
        {can ? <StatementPaste /> : null}
        {open.length ? (
          <ul className="mt-3 space-y-2.5">
            <Fold show={6} noun={['line', 'lines']}>
              {open.map((l) => (
                <li key={l.id} className="rounded-2xl bg-card p-5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{l.description}</span>
                      <span className="text-sm text-muted-foreground">
                        {longDate(l.line_date)}
                        {l.reference ? `, ${l.reference}` : ''}
                      </span>
                    </span>
                    <Money kobo={l.amount_kobo} className="shrink-0 font-semibold" />
                  </div>
                  {can && l.amount_kobo > 0 ? (
                    <MoneyInMatch lineId={l.id} amount={l.amount_kobo} candidates={incoming} />
                  ) : null}
                  {can ? <LineActions lineId={l.id} amount={l.amount_kobo} payments={payments} /> : null}
                </li>
              ))}
            </Fold>
          </ul>
        ) : b.lines.length ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-success">
            <CircleCheck aria-hidden className="size-4" />
            Every line is accounted for.
          </p>
        ) : null}
        {done.length ? (
          <ListCard className="mt-3 px-4">
            <Fold as="div" show={8} noun={['line', 'lines']}>
              {done.map((l) => (
                <Row
                  key={l.id}
                  label={l.description}
                  note={`${longDate(l.line_date)}. ${
                    l.payment_clearances
                      ? 'Clears a supplier payment.'
                      : l.settlements
                        ? `${l.settlements.channel === 'card' ? 'Card' : 'UPI'} settlement ${l.settlements.reference}.`
                        : l.platform_payouts
                          ? `${PLATFORM[l.platform_payouts.platform]} payout ${l.platform_payouts.utr}.`
                          : l.statement_line_notes?.note
                  }`}
                >
                  <Money kobo={l.amount_kobo} />
                </Row>
              ))}
            </Fold>
          </ListCard>
        ) : null}
      </Section>
    </div>
  );
}
