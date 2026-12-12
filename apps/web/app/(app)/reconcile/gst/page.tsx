import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet } from 'lucide-react';
import type { GstLine } from '@kanjo/core';
import { monthOf } from '@/server/accountant';
import { monthReports } from '@/server/month-reports';
import { has, requireViewer } from '@/server/session';
import { accountHref } from '@/lib/links';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Disclosure } from '@/components/kanjo/disclosure';
import { Button } from '@/components/ui/button';
import { ReconcileTabs } from '../tabs';
import { BillGstForm, InputCreditForm } from './forms';

const label = (month: string) =>
  new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}T00:00:00Z`),
  );
const short = (month: string) =>
  new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${month}T00:00:00Z`));
const shift = (month: string, n: number) => {
  const d = new Date(`${month}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

/** One line of the summary: what it is, and its tax by head, each opening the account it comes from. */
function TaxLine({ line, range }: { line: GstLine; range: { from: string; to: string } }) {
  const heads = (
    [
      ['CGST', line.cgst, '2310'],
      ['SGST', line.sgst, '2320'],
      ['IGST', line.igst, null],
      ['VAT', line.vat ?? 0, '2330'],
    ] as const
  ).filter(([, k]) => k !== 0);
  return (
    <li className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{line.label}</span>
        {line.taxable !== undefined ? (
          <span className="text-sm text-muted-foreground">
            on <Money kobo={line.taxable} />
          </span>
        ) : null}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {heads.map(([name, k, code]) => (
          <span key={name}>
            {code ? (
              <Link className="text-muted-foreground hover:underline" href={accountHref(code, range)}>
                {name}
              </Link>
            ) : (
              <span className="text-muted-foreground">{name}</span>
            )}{' '}
            <Money kobo={k} />
          </span>
        ))}
      </div>
      {line.note ? <p className="mt-1 text-sm text-muted-foreground">{line.note}</p> : null}
    </li>
  );
}

/** The month's GST in the return's shape, the outlet's claim setting, and the GST typed from each purchase bill. */
/** The month's two GST returns as files: the GSTR-1 (what was sold) and the GSTR-3B summary (the tax to pay). */
const RETURNS = [
  { report: 'gstr1', label: 'GSTR-1', note: 'Sales by table: 7, 8, 12, 13 and 14' },
  { report: 'gst', label: 'GSTR-3B summary', note: 'Tax on sales, input credit and what to pay' },
] as const;

export default async function Gst({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const month = monthOf((await searchParams).month);
  const r = await monthReports(v.outlet.id, month);
  const range = { from: r.from, to: r.to };
  const g = r.gst;
  const ym = month.slice(0, 7);
  const untyped = r.bills.filter((b) => !b.gst);

  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile/gst" />
      <div className="mb-5 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <Button asChild size="sm" variant="outline" className="justify-self-start">
          <Link
            href={`/reconcile/gst?month=${shift(month, -1)}`}
            aria-label={`Previous month, ${label(`${shift(month, -1)}-01`)}`}
          >
            <ChevronLeft aria-hidden />
            <span className="sm:hidden">{short(`${shift(month, -1)}-01`)}</span>
            <span className="hidden sm:inline">{label(`${shift(month, -1)}-01`)}</span>
          </Link>
        </Button>
        <span className="text-lg font-bold whitespace-nowrap">{label(month)}</span>
        <Button asChild size="sm" variant="outline" className="justify-self-end">
          <Link
            href={`/reconcile/gst?month=${shift(month, 1)}`}
            aria-label={`Next month, ${label(`${shift(month, 1)}-01`)}`}
          >
            <span className="sm:hidden">{short(`${shift(month, 1)}-01`)}</span>
            <span className="hidden sm:inline">{label(`${shift(month, 1)}-01`)}</span>
            <ChevronRight aria-hidden />
          </Link>
        </Button>
      </div>

      <Section
        title="Does the outlet claim input credit?"
        description="Most restaurants charge 5% GST and can’t claim the GST on their purchases. One charging 18% can. It applies to bills recorded from now on."
      >
        {v.readOnly ? (
          <p className="text-sm">{g.claims ? 'Yes: 18% with credit.' : 'No: 5% GST.'}</p>
        ) : (
          <InputCreditForm claims={g.claims} />
        )}
      </Section>

      <Section
        title="Returns to file"
        description="Drafts from the books for the accountant to check and file on the GST portal."
      >
        <ListCard className="px-4">
          {RETURNS.map((f) => (
            <Row key={f.report} label={f.label} note={f.note}>
              <span className="flex gap-4 text-sm">
                <a
                  href={`/reconcile/month/export?month=${ym}&report=${f.report}&format=csv`}
                  className="inline-flex items-center gap-1 font-semibold text-brand"
                  aria-label={`${f.label} as CSV`}
                >
                  <Download aria-hidden className="size-4" />
                  CSV
                </a>
                <a
                  href={`/reconcile/month/export?month=${ym}&report=${f.report}&format=xlsx`}
                  className="inline-flex items-center gap-1 font-semibold text-brand"
                  aria-label={`${f.label} as Excel`}
                >
                  <FileSpreadsheet aria-hidden className="size-4" />
                  Excel
                </a>
              </span>
            </Row>
          ))}
        </ListCard>
      </Section>

      <Section title="Summary">
        <h3 className="mb-2 px-1 text-sm font-semibold text-muted-foreground">Sales and the tax on them (table 3.1)</h3>
        <ul className="divide-y rounded-2xl bg-card">
          {g.outward.map((l) => (
            <TaxLine key={l.key} line={l} range={range} />
          ))}
        </ul>
        {g.platformSales ? (
          <ListCard className="mt-3 px-4">
            <Row
              label="Orders through the platforms (table 3.1.1)"
              note="Their GST is paid by the platform, section 9(5)"
            >
              <Money kobo={g.platformSales} />
            </Row>
          </ListCard>
        ) : null}
        {g.claims ? (
          <>
            <h3 className="mt-5 mb-2 px-1 text-sm font-semibold text-muted-foreground">Input credit (table 4)</h3>
            {g.inputs.length ? (
              <ul className="divide-y rounded-2xl bg-card">
                {g.inputs.map((l) => (
                  <TaxLine key={l.key} line={l} range={range} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No input credit this month.</p>
            )}
          </>
        ) : null}
        <ListCard className="mt-3 px-4">
          <Row label="CGST to pay">
            <Money kobo={g.payable.cgst} />
          </Row>
          <Row label="SGST to pay">
            <Money kobo={g.payable.sgst} />
          </Row>
          {g.carried.cgst || g.carried.sgst || g.carried.igst ? (
            <Row label="Input credit carried to next month">
              <Money kobo={g.carried.cgst + g.carried.sgst + g.carried.igst} />
            </Row>
          ) : null}
          {g.credits.tcs ? (
            <Row
              label={
                <Link className="hover:underline" href={accountHref('1320', range)}>
                  TCS the platforms collected
                </Link>
              }
              note="Claim it in the cash ledger"
            >
              <Money kobo={g.credits.tcs} />
            </Row>
          ) : null}
          {g.credits.tds ? (
            <Row
              label={
                <Link className="hover:underline" href={accountHref('1310', range)}>
                  TDS the platforms deducted
                </Link>
              }
              note="Against income tax"
            >
              <Money kobo={g.credits.tds} />
            </Row>
          ) : null}
        </ListCard>
        <div className="mt-3 space-y-1.5 text-sm text-muted-foreground">
          <p>
            A draft from the books for the accountant, who checks and files the return. The GST on delivery orders
            (section 9(5)) is treated as the platform’s to pay: confirm that with the accountant.
          </p>
          {g.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      </Section>

      <Section
        title="Purchase bills"
        aside={untyped.length ? `${untyped.length} without GST` : undefined}
        description={
          g.claims
            ? 'Type the GST from each bill: it moves from purchases to input credit.'
            : 'Type the GST from each bill for the purchase register. It stays part of the purchases’ cost.'
        }
      >
        {r.bills.length ? (
          <ul className="divide-y rounded-2xl bg-card">
            <Fold show={8} noun={['bill', 'bills']} className="px-4">
              {r.bills.map((b) => (
                <li key={b.document_id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {b.supplier}
                        {b.invoice_no ? ` ${b.invoice_no}` : ''}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {longDate(b.business_date)}
                        {b.supplier_gstin ? `, ${b.supplier_gstin}` : ''}
                      </div>
                    </div>
                    <Money kobo={b.amount_kobo} className="shrink-0 font-semibold" />
                  </div>
                  {b.gst ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      <span className="text-muted-foreground">
                        On <Money kobo={b.gst.taxable_kobo} />
                      </span>
                      {b.gst.igst_kobo ? (
                        <span>
                          IGST <Money kobo={b.gst.igst_kobo} />
                        </span>
                      ) : (
                        <>
                          <span>
                            CGST <Money kobo={b.gst.cgst_kobo} />
                          </span>
                          <span>
                            SGST <Money kobo={b.gst.sgst_kobo} />
                          </span>
                        </>
                      )}
                      {b.gst.claimed ? (
                        <StatusBadge tone="ok">Claimed</StatusBadge>
                      ) : (
                        <StatusBadge tone="quiet">In purchases</StatusBadge>
                      )}
                    </div>
                  ) : !v.readOnly ? (
                    <Disclosure className="mt-1" label="Add the GST">
                      <BillGstForm documentId={b.document_id} amount={b.amount_kobo} gstin={b.supplier_gstin} />
                    </Disclosure>
                  ) : (
                    <p className="mt-1 text-sm text-muted-foreground">GST not typed yet.</p>
                  )}
                </li>
              ))}
            </Fold>
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No purchase bills this month.</p>
        )}
      </Section>
    </div>
  );
}
