import { notFound } from 'next/navigation';
import { PAYMENT_METHOD_LABEL, PAYMENT_METHODS } from '@kanjo/core';
import { invoice } from '@/server/tables';
import { canSeeTableBills, requireViewer } from '@/server/session';
import { clock } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { Notice } from '@/components/kanjo/notice';
import { PageHeader, Row } from '@/components/kanjo/primitives';
import { tableName } from '@/components/kanjo/floor/lines';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'GST invoice' };

/** The SAC for restaurant service (food and drink served at the restaurant). */
const SAC = '996331';
const DATE = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});
/** A rate in basis points as a percentage: 250 → "2.5%", 1000 → "10%". */
const percent = (bp: number) => `${(bp / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

/**
 * One paid table bill in the GST invoice layout: the business's legal name, GSTIN and address, the SAC, the dishes, the
 * taxable value, CGST, SGST and the total. Every figure is the one the bill kept when it was paid; read only.
 */
export default async function TableBill({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer(canSeeTableBills);
  const found = await invoice(v, (await params).id);
  if (!found) notFound();
  const { bill: b, lines, issuer } = found;
  const biz = issuer.business;
  const outlet = issuer.outlet;
  const taxable = b.total_kobo - b.cgst_kobo - b.sgst_kobo; // the dishes after discounts, with the service charge
  const paid = b.bill_payments.filter((p) => !p.reversed_at);
  const byMethod = PAYMENT_METHODS.map((m) => {
    const parts = paid.filter((p) => p.method === m);
    return {
      m,
      n: parts.length,
      amount: parts.reduce((t, p) => t + p.amount_kobo, 0),
      tip: parts.reduce((t, p) => t + p.tip_kobo, 0),
    };
  }).filter((x) => x.n > 0);
  // The rates in force when the bill was paid, as the bill kept them; the business's current ones only for a bill paid
  // before they were kept. Each of CGST and SGST is half the GST rate.
  const gstBp = b.gst_rate_bp ?? biz?.gst_rate_bp ?? null;
  const serviceBp = b.service_charge_bp ?? biz?.service_charge_bp ?? null;
  const rate = gstBp !== null ? percent(gstBp / 2) : null;

  return (
    <div className="max-w-2xl">
      <PageHeader
        title={b.invoice_no ?? 'Table bill'}
        subtitle={`${tableName(b.dining_tables?.label ?? '?')}, paid ${DATE.format(new Date(b.paid_at))} at ${clock(b.paid_at)}`}
        back={{ href: `/table-bills?date=${b.business_date}`, label: 'Table bills' }}
      />

      {!biz?.gstin ? (
        <Notice tone="wait" className="mb-4">
          The business has no GSTIN on file, so this bill can&apos;t serve as a GST invoice until one is added.
        </Notice>
      ) : null}

      {/* Without a GSTIN it isn't a tax invoice (as Show bill says): headed "Bill" until the business adds one. */}
      <article className="rounded-2xl bg-card p-5 sm:p-6" aria-label={biz?.gstin ? 'GST invoice' : 'Bill'}>
        <header className="border-b pb-4 text-center">
          <p className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
            {biz?.gstin ? 'Tax invoice' : 'Bill'}
          </p>
          <h2 className="mt-1 text-lg font-bold">{biz?.legal_name || biz?.name || ''}</h2>
          {biz?.legal_name && biz.name && biz.name !== biz.legal_name ? (
            <p className="text-sm text-muted-foreground">{biz.name}</p>
          ) : null}
          {biz?.address ? <p className="mt-1 text-sm">{biz.address}</p> : null}
          <p className="mt-1 text-sm font-semibold figures">GSTIN {biz?.gstin ?? 'not on file'}</p>
          {outlet ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {[outlet.name, outlet.address, outlet.city].filter(Boolean).join(', ')}
            </p>
          ) : null}
          {outlet?.tax_id ? (
            <p className="text-sm text-muted-foreground figures">FSSAI licence no. {outlet.tax_id}</p>
          ) : null}
        </header>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-b py-4 text-sm">
          <div>
            <dt className="text-muted-foreground">Invoice no.</dt>
            <dd className="font-semibold figures">{b.invoice_no ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Date</dt>
            <dd className="font-semibold">
              {DATE.format(new Date(b.paid_at))}, {clock(b.paid_at)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Table</dt>
            <dd className="font-semibold">
              {b.dining_tables?.label ?? '?'}
              {b.covers ? `, ${b.covers === 1 ? '1 guest' : `${b.covers} guests`}` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">SAC</dt>
            <dd className="font-semibold figures">{SAC}, restaurant service</dd>
          </div>
          {biz?.state ? (
            <div className="col-span-2">
              <dt className="text-muted-foreground">Place of supply</dt>
              <dd className="font-semibold">{biz.state}</dd>
            </div>
          ) : null}
        </dl>

        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-0">Item</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead className="pr-0 text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={`${l.name}:${l.price_kobo}`}>
                <TableCell className="pl-0 whitespace-normal">{l.name}</TableCell>
                <TableCell className="text-right figures">{l.qty}</TableCell>
                <TableCell className="text-right">
                  <Money kobo={l.price_kobo} />
                </TableCell>
                <TableCell className="pr-0 text-right">
                  <Money kobo={l.price_kobo * l.qty} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        <div className="mt-2 border-t">
          <Row label="Dishes">
            <Money kobo={b.dishes_kobo} />
          </Row>
          {b.discounts_kobo ? (
            <Row label="Discount">
              <Money kobo={-b.discounts_kobo} plain />
            </Row>
          ) : null}
          {b.service_kobo ? (
            <Row label={serviceBp ? `Service charge at ${percent(serviceBp)}` : 'Service charge'}>
              <Money kobo={b.service_kobo} />
            </Row>
          ) : null}
          <Row label="Taxable value">
            <Money kobo={taxable} />
          </Row>
          <Row label={rate ? `CGST at ${rate}` : 'CGST'}>
            <Money kobo={b.cgst_kobo} />
          </Row>
          <Row label={rate ? `SGST at ${rate}` : 'SGST'}>
            <Money kobo={b.sgst_kobo} />
          </Row>
          <Row total label="Total">
            <Money kobo={b.total_kobo} />
          </Row>
        </div>

        <div className="mt-4 border-t pt-4 text-sm">
          <p className="font-semibold">Paid</p>
          <ul className="mt-1 space-y-1">
            {byMethod.map((x) => (
              <li key={x.m} className="flex items-baseline justify-between gap-3">
                <span>
                  {PAYMENT_METHOD_LABEL[x.m]}
                  {x.tip ? (
                    <span className="text-muted-foreground">
                      {' '}
                      (tip <Money kobo={x.tip} />)
                    </span>
                  ) : null}
                </span>
                <Money kobo={x.amount} />
              </li>
            ))}
            {!byMethod.length ? <li className="text-muted-foreground">No payment recorded</li> : null}
          </ul>
          {b.tips_kobo ? (
            <p className="mt-2 text-muted-foreground">
              Tips of <Money kobo={b.tips_kobo} /> were paid on top of the bill and go to the staff.
            </p>
          ) : null}
          {b.reopened_count > 0 ? (
            <p className="mt-2 text-muted-foreground">
              This bill was reopened and paid again; it keeps its invoice number.
            </p>
          ) : null}
        </div>
      </article>
    </div>
  );
}
