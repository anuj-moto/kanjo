import { CircleCheck } from 'lucide-react';
import { reconItems, supplierStatements } from '@/server/accountant';
import { supplierBalances } from '@/server/books';
import { select } from '@/server/db';
import { has, requireViewer, today } from '@/server/session';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { ExplainItem, SupplierStatementForm } from '../forms';
import { ReconcileTabs } from '../tabs';

/** Each supplier's statement against its ledger. A difference waits here until the accountant explains it. */
export default async function Statements() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const who = { personId: v.person.id };
  const [rows, items, sups, balances] = await Promise.all([
    supplierStatements(v.person.id, v.outlet.id),
    reconItems(v.person.id, v.outlet.id),
    select<{ id: string; name: string }>(
      who,
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&approval=eq.approved&order=name`,
    ),
    supplierBalances(who, v.outlet.id),
  ]);
  const open = items.filter((i) => i.status === 'open');
  const last = (id: string) => rows.find((r) => r.supplier_id === id);
  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile/statements" />

      <Section title="Differences to explain" aside={open.length ? `${open.length}` : undefined}>
        {open.length ? (
          <ul className="space-y-2.5">
            {open.map((i) => (
              <li key={i.id} className="rounded-xl border border-warning/30 bg-card p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{i.title}</span>
                  <Money kobo={i.difference_kobo} className="shrink-0 font-semibold" />
                </div>
                <p className="text-sm text-muted-foreground">
                  {i.difference_kobo > 0
                    ? 'They say the business owes more than the books do.'
                    : 'They say the business owes less than the books do.'}
                </p>
                {!v.readOnly ? <ExplainItem id={i.id} difference={i.difference_kobo} /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm font-medium text-success">
            <CircleCheck aria-hidden className="size-4" />
            Nothing waiting to be explained.
          </p>
        )}
      </Section>

      {!v.readOnly ? (
        <Section title="Enter a statement">
          <SupplierStatementForm suppliers={sups} today={today()} />
        </Section>
      ) : null}

      <Section title="Suppliers">
        <ListCard className="px-4">
          {balances.map((b) => {
            const s = last(b.supplier_id);
            return (
              <Row
                key={b.supplier_id}
                label={b.name}
                note={
                  s ? (
                    <>
                      Statement to {longDate(s.period_end)}: <Money kobo={s.balance_kobo} />, ledger{' '}
                      <Money kobo={s.ledger_kobo} />
                    </>
                  ) : (
                    'No statement entered yet'
                  )
                }
              >
                <span className="flex flex-col items-end gap-1">
                  <Money kobo={b.owed_kobo} />
                  {s ? (
                    s.balance_kobo === s.ledger_kobo ? (
                      <StatusBadge tone="ok">Agrees</StatusBadge>
                    ) : (
                      <StatusBadge tone="wait">Differs</StatusBadge>
                    )
                  ) : null}
                </span>
              </Row>
            );
          })}
        </ListCard>
      </Section>

      {items.some((i) => i.status === 'explained') ? (
        <Section title="Explained">
          <ListCard className="px-4">
            {items
              .filter((i) => i.status === 'explained')
              .map((i) => (
                <Row key={i.id} label={i.title} note={i.explanation ?? undefined}>
                  <Money kobo={i.difference_kobo} />
                </Row>
              ))}
          </ListCard>
        </Section>
      ) : null}
      <p className="mt-4 text-xs text-muted-foreground">
        A bank balance that differs from the books is listed here too.
      </p>
    </div>
  );
}
