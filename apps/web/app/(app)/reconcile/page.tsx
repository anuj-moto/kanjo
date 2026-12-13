import { Bike, CreditCard, Landmark } from 'lucide-react';
import { AGE_BUCKETS, PLATFORM_NAMES } from '@kanjo/core';
import { seal, sealDigits, supplierBalances, trialBalance } from '../../../server/books';
import { floorOn, has, requireViewer, today } from '../../../server/session';
import { Money } from '@/components/kanjo/money';
import { EmptyNote, ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { Status } from '@/components/kanjo/status';
import { unsettledDays } from '@/server/close';
import { longDate } from '@/components/kanjo/format';
import { SettlementForm, UpiSettlementForm } from '../close/steps';
import { legacyTaxDraft } from '@/server/tax-split';
import { OldTaxSplit } from './forms';
import { moneyInView } from '@/server/money-in';
import { PayoutImport, SettlementByHand, SettlementImport, TermsForm } from './money-in';
import { Disclosure } from '@/components/kanjo/disclosure';
import { ReconcileTabs } from './tabs';
import { Card } from '@/components/ui/card';

export default async function Reconcile() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const who = { personId: v.person.id };
  const [tb, suppliers, sealed, waiting, oldTax, money] = await Promise.all([
    trialBalance(who, v.outlet.id),
    supplierBalances(who, v.outlet.id),
    seal(who, v.outlet.id),
    unsettledDays(v.person.id, v.outlet.id),
    legacyTaxDraft(v.outlet.id, floorOn(v)),
    moneyInView(v.person.id, v.outlet.id),
  ]);

  const net = (code: string) => {
    const r = tb.find((x) => x.account_code === code);
    return r ? r.debit_kobo - r.credit_kobo : 0;
  };
  const control = -net('2000');
  const ledgers = suppliers.reduce((t, s) => t + s.owed_kobo, 0);
  const debits = tb.reduce((t, r) => t + r.debit_kobo, 0);
  const credits = tb.reduce((t, r) => t + r.credit_kobo, 0);
  const card = net('1010');
  const upi = net('1015');
  // Money still to arrive, by age: card and UPI after the close, and what each platform still owes for its orders.
  const aged = [
    { label: 'Card', rows: money.cardAgeing },
    { label: 'UPI', rows: money.upiAgeing },
    ...money.platforms.map((p) => ({ label: PLATFORM_NAMES[p.platform], rows: p.ageing })),
  ].filter((a) => a.rows.some((r) => r.amount > 0));
  const late = aged.reduce((t, a) => t + a.rows.slice(2).reduce((x, r) => x + r.amount, 0), 0);

  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile" />

      <Section
        title="Money to arrive"
        aside={
          !aged.length ? (
            <Status tone="ok">Nothing waiting</Status>
          ) : late ? (
            <Status tone="stop">
              Over 15 days: <Money kobo={late} />
            </Status>
          ) : (
            <Status tone="wait">Waiting</Status>
          )
        }
      >
        {aged.length ? (
          <ListCard className="overflow-x-auto px-4 py-2">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 font-medium">From</th>
                  {AGE_BUCKETS.map((b) => (
                    <th key={b} className="py-2 text-right font-medium">
                      {b}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {aged.map((a) => (
                  <tr key={a.label} className="border-t border-foreground/[0.06]">
                    <td className="py-2 font-medium">{a.label}</td>
                    {a.rows.map((r, i) => (
                      <td
                        key={r.bucket}
                        className={`py-2 text-right ${i >= 2 && r.amount ? 'font-semibold text-destructive' : ''}`}
                      >
                        {r.amount ? <Money kobo={r.amount} /> : '–'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </ListCard>
        ) : (
          <EmptyNote icon={CreditCard}>
            Card, UPI and platform money from closed days shows here, by age, until it reaches the bank.
          </EmptyNote>
        )}
      </Section>

      <Section
        title="Settlements"
        aside={waiting.length ? `${waiting.length} waiting` : <Status tone="ok">None waiting</Status>}
      >
        {waiting.length ? (
          <ul className="space-y-3">
            {waiting.map((d) => (
              <li key={d.business_date}>
                <Card className="gap-3 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold">{longDate(d.business_date)}</span>
                    <span className="flex gap-4 text-sm text-muted-foreground">
                      {d.card_open ? (
                        <span>
                          Card {d.card_part ? 'still ' : ''}
                          <Money kobo={d.card_kobo} className="font-semibold text-foreground" />
                        </span>
                      ) : null}
                      {d.upi_kobo ? (
                        <span>
                          UPI {d.upi_part ? 'still ' : ''}
                          <Money kobo={d.upi_kobo} className="font-semibold text-foreground" />
                        </span>
                      ) : null}
                    </span>
                  </div>
                  {d.card_part || d.upi_part ? (
                    <p className="text-sm text-muted-foreground">
                      A settlement cleared part of this day. Record the rest below, with the settlement that pays it.
                    </p>
                  ) : null}
                  {v.readOnly ? null : (
                    <>
                      {d.card_open && !d.card_part ? (
                        <SettlementForm date={d.business_date} card={d.card_kobo} />
                      ) : null}
                      {d.card_open && !d.card_part && d.upi_kobo && !d.upi_part ? <hr className="my-1" /> : null}
                      {d.upi_kobo && !d.upi_part ? <UpiSettlementForm date={d.business_date} upi={d.upi_kobo} /> : null}
                    </>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNote icon={CreditCard}>
            Closed days appear here until their card and UPI money reaches the bank. Settling both makes the day final.
          </EmptyNote>
        )}
        {v.readOnly ? null : (
          <div className="mt-4 space-y-3">
            <Disclosure label="Upload a settlement file">
              <div className="mt-3">
                <SettlementImport />
              </div>
            </Disclosure>
            {waiting.length ? (
              <Disclosure label="Record a settlement for several days, or part of one">
                <div className="mt-3">
                  <SettlementByHand
                    today={today()}
                    days={waiting.map((d) => ({ date: d.business_date, card: d.card_kobo, upi: d.upi_kobo }))}
                  />
                </div>
              </Disclosure>
            ) : null}
          </div>
        )}
        {money.settlements.length ? (
          <ListCard className="mt-4 px-4">
            {money.settlements.slice(0, 6).map((x) => (
              <Row
                key={x.id}
                label={`${x.channel === 'card' ? 'Card' : 'UPI'} ${x.reference}`}
                note={
                  <>
                    {x.settlement_days.length} {x.settlement_days.length === 1 ? 'day' : 'days'}, fees{' '}
                    <Money kobo={x.fee_kobo + x.fee_gst_kobo} />.{' '}
                    {x.statement_line_id ? 'On the bank statement.' : 'Not yet on the bank statement.'}
                  </>
                }
              >
                <Money kobo={x.net_kobo} />
              </Row>
            ))}
          </ListCard>
        ) : null}
      </Section>

      <Section
        title="Platform payouts"
        aside={
          money.platforms.some((p) => p.owed > 0) ? (
            <>
              Owed <Money kobo={money.platforms.reduce((t, p) => t + p.owed, 0)} />
            </>
          ) : (
            <Status tone="ok">Nothing owed</Status>
          )
        }
      >
        {money.platforms.length ? (
          <ListCard className="mb-4 px-4">
            {money.platforms.map((p) => (
              <Row
                key={p.platform}
                label={PLATFORM_NAMES[p.platform]}
                note={
                  <>
                    {p.terms
                      ? `Commission ${p.terms.commission_bp / 100}% from ${p.terms.effective_from}`
                      : 'No commission rate set'}
                    {p.oldestUnpaid ? `. Oldest unpaid order day ${p.oldestUnpaid}` : ''}
                    {p.overpaid.length ? (
                      <span className="text-destructive">
                        . Paid beyond what the report shows on {p.overpaid.length}{' '}
                        {p.overpaid.length === 1 ? 'day' : 'days'}
                      </span>
                    ) : null}
                  </>
                }
              >
                <Money kobo={p.owed} />
              </Row>
            ))}
          </ListCard>
        ) : (
          <EmptyNote icon={Bike}>
            Swiggy, Zomato and District orders on the day reports show here until each platform pays for them.
          </EmptyNote>
        )}
        {v.readOnly ? null : (
          <div className="space-y-3">
            <Disclosure label="Upload a payout file">
              <div className="mt-3">
                <PayoutImport platforms={['swiggy', 'zomato', 'district']} />
              </div>
            </Disclosure>
            <Disclosure label="Set a platform’s commission">
              <div className="mt-3">
                <TermsForm today={today()} />
              </div>
            </Disclosure>
          </div>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          GST a platform paid on its orders itself (section 9(5)) comes off CGST and SGST payable, half each. Your
          accountant should confirm this treatment before the returns are filed.
        </p>
        {money.payouts.length ? (
          <ListCard className="mt-4 px-4">
            {money.payouts.slice(0, 6).map((x) => (
              <Row
                key={x.id}
                label={`${PLATFORM_NAMES[x.platform]} ${x.utr}`}
                note={
                  <>
                    Orders <Money kobo={x.orders_kobo} />, kept <Money kobo={x.orders_kobo - x.net_kobo} />.{' '}
                    {x.statement_line_id ? 'On the bank statement.' : 'Not yet on the bank statement.'}
                  </>
                }
              >
                <Money kobo={x.net_kobo} />
              </Row>
            ))}
          </ListCard>
        ) : null}
      </Section>

      <Section
        title="Payables control"
        aside={control === ledgers ? <Status tone="ok">Agrees</Status> : <Status tone="stop">Differs</Status>}
      >
        <ListCard className="px-4">
          <Row label="Supplier ledgers added up">
            <Money kobo={ledgers} />
          </Row>
          <Row label="Accounts payable, account 2000">
            <Money kobo={control} />
          </Row>
          <Row total label="Difference">
            <Money kobo={ledgers - control} />
          </Row>
        </ListCard>
      </Section>

      <Section
        title="Ledger integrity"
        aside={
          sealed.brokenAt === null && debits === credits ? (
            <Status tone="ok">Intact</Status>
          ) : (
            <Status tone="stop">Broken</Status>
          )
        }
      >
        <ListCard className="px-4">
          <Row
            label="Seal on every entry"
            note={sealed.last ? `Latest seal ${sealDigits(sealed.last)}` : 'No entries yet'}
          >
            {sealed.brokenAt === null ? (
              <Status tone="ok">Checks out</Status>
            ) : (
              <Status tone="stop">Entry {sealed.brokenAt} changed</Status>
            )}
          </Row>
          <Row
            label="Debits against credits"
            note={
              <>
                Debits <Money kobo={debits} />, credits <Money kobo={credits} />
              </>
            }
          >
            {debits === credits ? <Status tone="ok">Equal</Status> : <Status tone="stop">Differ</Status>}
          </Row>
        </ListCard>
      </Section>

      <Section
        title="Card, UPI and platforms"
        aside={
          card === 0 && upi === 0 && !net('1110') && !net('1120') && !net('1130') ? (
            <Status tone="ok">Settled</Status>
          ) : (
            <Status tone="wait">Waiting</Status>
          )
        }
      >
        <ListCard className="px-4">
          <Row
            label="Card sales not yet settled by the card provider"
            note="Card sales wait here until the settlement clears them"
          >
            <Money kobo={card} />
          </Row>
          <Row label="UPI sales not yet in the bank" note="UPI sales wait here until the UPI settlement clears them">
            <Money kobo={upi} />
          </Row>
          {(['1110', '1120', '1130'] as const).map((code, i) =>
            net(code) ? (
              <Row
                key={code}
                label={`Owed by ${['Swiggy', 'Zomato', 'District'][i]}`}
                note={`Account ${code}, until its payout`}
              >
                <Money kobo={net(code)} />
              </Row>
            ) : null,
          )}
        </ListCard>
      </Section>

      {oldTax.held > 0 || oldTax.proposed > 0 ? (
        <Section
          title="Taxes posted before the split"
          aside={
            oldTax.days.length ? (
              `${oldTax.days.length} ${oldTax.days.length === 1 ? 'day' : 'days'} to move`
            ) : (
              <Status tone="wait">With the owner</Status>
            )
          }
        >
          <p className="mb-3 text-sm text-muted-foreground">
            Days closed before each tax had its own account put every tax, and the service charge, in one account. Those
            days stay as they closed. One correction moves what they left there to CGST, SGST, VAT and service charge,
            and each day’s split is kept for the returns. The service charge in it counts as income on the day the owner
            approves.
          </p>
          <ListCard className="mb-4 px-4">
            <Row label="Held in the old tax account">
              <Money kobo={oldTax.held} />
            </Row>
            {oldTax.proposed ? (
              <Row label="Waiting for the owner in a correction">
                <Money kobo={oldTax.proposed} />
              </Row>
            ) : null}
            {oldTax.other ? (
              <Row label="Put there by anything but a day’s sales" note="Not split here: correct it with an adjustment">
                <Money kobo={oldTax.other} />
              </Row>
            ) : null}
          </ListCard>
          {oldTax.days.length && !v.readOnly ? (
            <OldTaxSplit days={oldTax.days} />
          ) : oldTax.days.length ? null : (
            <EmptyNote icon={Landmark}>Every day is in a correction.</EmptyNote>
          )}
        </Section>
      ) : null}

      <p className="mt-8 text-sm text-muted-foreground">
        Sales, card slip and cash reconciliations arrive with the sales screens; supplier statements and the bank with
        month end.
      </p>
    </div>
  );
}
