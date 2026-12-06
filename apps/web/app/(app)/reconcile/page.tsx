import { CreditCard } from 'lucide-react';
import { seal, sealDigits, supplierBalances, trialBalance } from '../../../server/books';
import { has, requireViewer } from '../../../server/session';
import { Money } from '@/components/ki/money';
import { EmptyNote, ListCard, PageHeader, Row, Section } from '@/components/ki/primitives';
import { Status } from '@/components/ki/status';
import { unsettledDays } from '@/server/close';
import { longDate } from '@/components/ki/format';
import { SettlementForm } from '../close/steps';
import { ReconcileTabs } from './tabs';
import { Card } from '@/components/ui/card';

export default async function Reconcile() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const who = { personId: v.person.id };
  const [tb, suppliers, sealed, waiting] = await Promise.all([trialBalance(who, v.outlet.id), supplierBalances(who, v.outlet.id), seal(who, v.outlet.id), unsettledDays(v.person.id, v.outlet.id)]);

  const net = (code: string) => { const r = tb.find((x) => x.account_code === code); return r ? r.debit_kobo - r.credit_kobo : 0; };
  const control = -net('2000');
  const ledgers = suppliers.reduce((t, s) => t + s.owed_kobo, 0);
  const debits = tb.reduce((t, r) => t + r.debit_kobo, 0);
  const credits = tb.reduce((t, r) => t + r.credit_kobo, 0);
  const card = net('1010');

  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" subtitle="Records from different places, compared. A difference is never hidden; it waits here until someone explains it." />
      <ReconcileTabs current="/reconcile" />

      <Section title="Card settlements" aside={waiting.length ? `${waiting.length} waiting` : <Status tone="ok">None waiting</Status>}>
        {waiting.length ? (
          <ul className="space-y-3">
            {waiting.map((d) => (
              <li key={d.business_date}>
                <Card className="gap-3 p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold">{longDate(d.business_date)}</span>
                    <span className="text-sm text-muted-foreground">Card sales <Money kobo={d.card_kobo} className="font-semibold text-foreground" /></span>
                  </div>
                  {v.readOnly ? null : <SettlementForm date={d.business_date} card={d.card_kobo} />}
                </Card>
              </li>
            ))}
          </ul>
        ) : <EmptyNote icon={CreditCard}>Closed days appear here until their card sales are settled. Settling makes the day final.</EmptyNote>}
      </Section>

      <Section title="Payables control" aside={control === ledgers ? <Status tone="ok">Agrees</Status> : <Status tone="stop">Differs</Status>}>
        <ListCard className="px-4">
          <Row label="Supplier ledgers added up"><Money kobo={ledgers} /></Row>
          <Row label="Accounts payable, account 2000"><Money kobo={control} /></Row>
          <Row total label="Difference"><Money kobo={ledgers - control} /></Row>
        </ListCard>
      </Section>

      <Section title="Ledger integrity" aside={sealed.brokenAt === null && debits === credits ? <Status tone="ok">Intact</Status> : <Status tone="stop">Broken</Status>}>
        <ListCard className="px-4">
          <Row label="Seal on every entry" note={sealed.last ? `Latest seal ${sealDigits(sealed.last)}` : 'No entries yet'}>
            {sealed.brokenAt === null ? <Status tone="ok">Checks out</Status> : <Status tone="stop">Entry {sealed.brokenAt} changed</Status>}
          </Row>
          <Row label="Debits against credits" note={<>Debits <Money kobo={debits} />, credits <Money kobo={credits} /></>}>
            {debits === credits ? <Status tone="ok">Equal</Status> : <Status tone="stop">Differ</Status>}
          </Row>
        </ListCard>
      </Section>

      <Section title="Card clearing" aside={card === 0 ? <Status tone="ok">Settled</Status> : <Status tone="wait">Waiting</Status>}>
        <ListCard className="px-4">
          <Row label="Card sales not yet settled by the card provider" note="Card sales wait here until the settlement clears them"><Money kobo={card} /></Row>
        </ListCard>
      </Section>

      <p className="mt-8 text-sm text-muted-foreground">Sales, card slip and cash reconciliations arrive with the sales screens; supplier statements and the bank with month end.</p>
    </div>
  );
}
