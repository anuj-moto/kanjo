import Link from 'next/link';
import { ChevronRight, HandCoins, Landmark, ReceiptIndianRupee, Sparkles } from 'lucide-react';
import { PAYMENT_METHOD_LABEL, PAYMENT_METHODS, type PaymentMethod } from '@kanjo/core';
import { billDays, paidBills, type PaidBill } from '@/server/tables';
import { canSeeTableBills, requireViewer, today } from '@/server/session';
import { DaySwitcher } from '@/components/kanjo/day-switcher';
import { clock, longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { HeroCard, StatCard } from '@/components/kanjo/stat-card';
import { StatusBadge } from '@/components/kanjo/status';
import { tableName } from '@/components/kanjo/floor/lines';

export const metadata = { title: 'Table bills' };

const sum = (bills: PaidBill[], k: 'total_kobo' | 'cgst_kobo' | 'sgst_kobo' | 'service_kobo' | 'tips_kobo') =>
  bills.reduce((t, b) => t + (b[k] ?? 0), 0);
/** The payment methods on a bill, in the usual order, from its parts that weren't reversed. */
const methodsOf = (b: PaidBill) => {
  const used = new Set(b.bill_payments.filter((p) => !p.reversed_at).map((p) => p.method));
  return (
    PAYMENT_METHODS.filter((m: PaymentMethod) => used.has(m))
      .map((m) => PAYMENT_METHOD_LABEL[m])
      .join(', ') || 'No payment recorded'
  );
};

/**
 * A day's paid table bills at the outlet: the GST at the top, then each bill, which opens as its GST invoice. Read only,
 * for the owner, the GM and the accountant. The figures are the totals each bill kept when it was paid.
 */
export default async function TableBills({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const v = await requireViewer(canSeeTableBills);
  const day = today();
  const asked = (await searchParams).date;
  const date =
    asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(`${asked}T00:00:00Z`)) ? asked : day;
  const [bills, days] = await Promise.all([paidBills(v, date), billDays(v, day)]);

  const all = [...new Set([...days, day, date])].sort().reverse();
  const option = (d: string) => ({ date: d, label: longDate(d), isToday: d === day });
  const prev = all.find((d) => d < date) ?? null;
  const next = [...all].reverse().find((d) => d > date) ?? null;

  const cgst = sum(bills, 'cgst_kobo'),
    sgst = sum(bills, 'sgst_kobo');

  return (
    <div className="max-w-2xl">
      <PageHeader title="Table bills" />
      <DaySwitcher
        basePath="/table-bills"
        current={option(date)}
        prev={prev ? option(prev) : null}
        next={next ? option(next) : null}
        days={all.map(option)}
      />

      {bills.length ? (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <HeroCard
                label={date === day ? 'Paid today, with GST' : `Paid on ${longDate(date)}, with GST`}
                foot={`${bills.length === 1 ? '1 bill' : `${bills.length} bills`}. Tips are on top and not part of the bills.`}
              >
                <Money kobo={sum(bills, 'total_kobo')} variant="hero" />
              </HeroCard>
            </div>
            <StatCard
              label="GST"
              icon={Landmark}
              note={
                <>
                  CGST <Money kobo={cgst} />, SGST <Money kobo={sgst} />
                </>
              }
            >
              <Money kobo={cgst + sgst} variant="stat" />
            </StatCard>
            <StatCard label="Service charge" icon={Sparkles}>
              <Money kobo={sum(bills, 'service_kobo')} variant="stat" />
            </StatCard>
            <StatCard label="Tips" icon={HandCoins} className="col-span-2">
              <Money kobo={sum(bills, 'tips_kobo')} variant="stat" />
            </StatCard>
          </div>

          <Section title="Bills" aside={`${bills.length}`} className="mt-8">
            <ListCard>
              <ul className="divide-y">
                {bills.map((b) => (
                  <li key={b.id}>
                    <Link
                      href={`/table-bills/${b.id}`}
                      className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-accent/60"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-semibold figures">{b.invoice_no ?? 'No invoice number'}</span>
                          <Money kobo={b.total_kobo} className="shrink-0 font-semibold" />
                        </div>
                        <p className="mt-0.5 text-sm text-muted-foreground">
                          {tableName(b.dining_tables?.label ?? '?')}, {clock(b.paid_at)}. {methodsOf(b)}.
                        </p>
                        <p className="mt-0.5 text-sm text-muted-foreground figures">
                          GST <Money kobo={b.cgst_kobo + b.sgst_kobo} /> (CGST <Money kobo={b.cgst_kobo} />, SGST{' '}
                          <Money kobo={b.sgst_kobo} />)
                          {b.service_kobo ? (
                            <>
                              , service <Money kobo={b.service_kobo} />
                            </>
                          ) : null}
                          {b.tips_kobo ? (
                            <>
                              , tip <Money kobo={b.tips_kobo} />
                            </>
                          ) : null}
                        </p>
                        {b.reopened_count > 0 ? (
                          <StatusBadge tone="info" className="mt-1.5">
                            Reopened and paid again
                          </StatusBadge>
                        ) : null}
                      </div>
                      <ChevronRight aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            </ListCard>
          </Section>
        </>
      ) : (
        <EmptyState
          className="mt-6"
          icon={ReceiptIndianRupee}
          title={date === day ? 'No bills paid yet today' : 'No bills paid that day'}
        >
          Each bill shows here once it is paid at the table.
        </EmptyState>
      )}
    </div>
  );
}
