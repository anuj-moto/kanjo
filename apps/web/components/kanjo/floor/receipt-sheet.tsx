'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ChevronLeft, Printer } from 'lucide-react';
import { PAYMENT_METHOD_LABEL, isLiveLine } from '@kanjo/core';
import type { VisitDetail } from '@/server/floor';
import { SAC, percent } from './bill-text';
import { groupLines, tableName } from './lines';
import { Money } from '@/components/kanjo/money';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** Roll widths, and what a printer of each can print across (its head is narrower than the paper). */
const WIDTHS = { '80': '72mm', '58': '48mm' } as const;
type Width = keyof typeof WIDTHS;
/** The printer is the device's, not the outlet's: each phone or till remembers its own roll. */
const KEY = 'kanjo.receipt.width';

// The receipt stands on its own, lifted out to the page's body: on screen a preview on a grey ground, in print only the
// receipt, black on white, no margins (the printer's driver sets the roll; the receipt sets its width).
const CSS = `
@page { margin: 0; }
.kanjo-receipt { box-sizing: border-box; width: var(--kanjo-receipt-w); padding: 3mm 0 6mm; background: #fff; color: #000;
  font: 400 9.5pt/1.3 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
.kanjo-receipt[data-w="58"] { font-size: 8.5pt; }
.kanjo-receipt .c { text-align: center; }
.kanjo-receipt .name { font-size: 1.45em; font-weight: 800; line-height: 1.15; overflow-wrap: anywhere; }
.kanjo-receipt .small { font-size: 0.9em; }
.kanjo-receipt .rule { border: 0; border-top: 0.3mm dashed #000; margin: 2mm 0; }
.kanjo-receipt .row { display: flex; justify-content: space-between; align-items: baseline; gap: 2mm; }
.kanjo-receipt .row > :last-child { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.kanjo-receipt .dish { margin: 0.8mm 0; break-inside: avoid; }
.kanjo-receipt .dish .what { min-width: 0; overflow-wrap: anywhere; }
.kanjo-receipt .total { font-size: 1.35em; font-weight: 800; margin-top: 1mm; }
.kanjo-receipt b { font-weight: 700; }
@media screen {
  .kanjo-receipt { margin: 0 auto; padding: 5mm 4mm 8mm; width: calc(var(--kanjo-receipt-w) + 8mm); box-shadow: 0 1px 6px rgb(0 0 0 / 0.18); }
}
@media print {
  html, body { background: #fff !important; }
  body > *:not(.kanjo-receipt-root) { display: none !important; }
  .kanjo-receipt-root { position: static !important; inset: auto !important; overflow: visible !important; background: #fff !important; padding: 0 !important; }
  .kanjo-receipt-toolbar { display: none !important; }
  .kanjo-receipt { margin: 0 auto; }
}
`;

/**
 * A table's bill as a printed receipt, for a receipt printer the browser prints to: the same figures as Show bill (the
 * database's, at the bill's own rates), narrowed to an 80 mm or 58 mm roll. Before payment it is the bill to check;
 * once paid it carries its number, and is a tax invoice when the business has a GSTIN. Printing records nothing.
 */
export function ReceiptSheet({ d, printedAt }: { d: VisitDetail; printedAt: string }) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState<Width>('80');
  useEffect(() => {
    setBody(document.body);
    const saved = localStorage.getItem(KEY);
    if (saved === '58' || saved === '80') setWidth(saved);
  }, []);
  const pick = (w: string) => {
    if (w !== '58' && w !== '80') return;
    setWidth(w);
    try {
      localStorage.setItem(KEY, w);
    } catch {
      /* private mode: this print only */
    }
  };
  if (!body) return <p className="text-muted-foreground">Preparing the bill…</p>;

  const { bill, visit } = d;
  const back = `/floor/visit/${visit.id}`;
  return createPortal(
    <div
      className="kanjo-receipt-root fixed inset-0 z-[100] overflow-y-auto bg-[#e5e7eb] pb-8 text-black"
      style={{ ['--kanjo-receipt-w' as string]: WIDTHS[width] }}
    >
      <style>{CSS}</style>
      <div className="kanjo-receipt-toolbar sticky top-0 z-10 mb-6 flex flex-wrap items-center gap-3 border-b bg-white px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <Button asChild variant="ghost" className="text-black hover:bg-black/5">
          <Link href={back}>
            <ChevronLeft aria-hidden />
            {tableName(visit.tableLabel)}
          </Link>
        </Button>
        <div className="order-last flex w-full items-center gap-2 sm:order-none sm:w-auto sm:flex-1">
          <span id="roll" className="text-sm text-neutral-600">
            Paper
          </span>
          <ToggleGroup type="single" variant="outline" value={width} onValueChange={pick} aria-labelledby="roll">
            <ToggleGroupItem value="80" className="h-11 px-3 text-black">
              80 mm
            </ToggleGroupItem>
            <ToggleGroupItem value="58" className="h-11 px-3 text-black">
              58 mm
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <Button onClick={() => window.print()} disabled={!bill} className="ml-auto">
          <Printer aria-hidden />
          Print
        </Button>
      </div>
      {bill ? (
        <Receipt d={d} width={width} printedAt={printedAt} />
      ) : (
        <p className="mx-auto max-w-sm px-4 text-center text-neutral-700">
          Nothing is on this bill yet, so there is nothing to print.
        </p>
      )}
    </div>,
    body,
  );
}

function Receipt({ d, width, printedAt }: { d: VisitDetail; width: Width; printedAt: string }) {
  const { header: h, bill, visit } = d;
  if (!bill) return null;
  const paid = visit.status === 'paid';
  const groups = groupLines(
    d.lines.filter((l) => isLiveLine(l.status)).map((l) => ({ ...l, status: 'served' as const })),
  );
  const half = bill.gst_rate_bp / 2;
  const payments = d.payments.filter((p) => !p.reversed);
  return (
    <article className="kanjo-receipt" data-w={width} aria-label="Printed bill">
      <div className="c">
        <div className="name">{h.tradeName}</div>
        {h.legalName !== h.tradeName ? <div>{h.legalName}</div> : null}
        {h.address ? <div className="small">{h.address}</div> : null}
        <div className="small">{h.gstin ? `GSTIN ${h.gstin}` : 'GSTIN not given'}</div>
        <div className="small">SAC {SAC}</div>
      </div>
      <hr className="rule" />
      <div className="c">
        <b>{paid && h.gstin ? 'Tax invoice' : paid ? 'Bill' : 'Bill, not yet paid'}</b>
      </div>
      <div className="row">
        <span>{tableName(visit.tableLabel)}</span>
        <span>{visit.covers ? `${visit.covers} ${visit.covers === 1 ? 'guest' : 'guests'}` : ''}</span>
      </div>
      {visit.invoice_no ? (
        <div className="row">
          <span>Bill number</span>
          <b>{visit.invoice_no}</b>
        </div>
      ) : null}
      {paid && visit.paidWhen ? (
        <div className="row">
          <span>Paid</span>
          <span>{visit.paidWhen}</span>
        </div>
      ) : (
        <div className="row">
          <span>Printed</span>
          <span>{printedAt}</span>
        </div>
      )}
      <hr className="rule" />
      {groups.map((g) => (
        <div key={g.key} className="dish">
          <div className="row">
            <span className="what">{g.name}</span>
            <Money kobo={g.ids.length * g.price_kobo} />
          </div>
          {g.ids.length > 1 ? (
            <div className="small">
              {g.ids.length} × <Money kobo={g.price_kobo} />
            </div>
          ) : null}
        </div>
      ))}
      <hr className="rule" />
      <Line label="Dishes">
        <Money kobo={bill.dishes_kobo} />
      </Line>
      {bill.discounts_kobo ? (
        <Line label="Discount">
          −<Money kobo={bill.discounts_kobo} />
        </Line>
      ) : null}
      {bill.service_kobo ? (
        <Line label={`Service charge ${percent(bill.service_charge_bp)}`}>
          <Money kobo={bill.service_kobo} />
        </Line>
      ) : null}
      <Line label={<b>Taxable value</b>}>
        <b>
          <Money kobo={bill.taxable_kobo} />
        </b>
      </Line>
      <Line label={`CGST ${percent(half)}`}>
        <Money kobo={bill.cgst_kobo} />
      </Line>
      <Line label={`SGST ${percent(half)}`}>
        <Money kobo={bill.sgst_kobo} />
      </Line>
      <div className="row total">
        <span>Total</span>
        <Money kobo={bill.total_kobo} />
      </div>
      {paid && payments.length ? (
        <>
          <hr className="rule" />
          {payments.map((p) => (
            <Line key={p.id} label={PAYMENT_METHOD_LABEL[p.method]}>
              <Money kobo={p.amount_kobo} />
            </Line>
          ))}
          {bill.tips_kobo ? (
            <Line label="Tips">
              <Money kobo={bill.tips_kobo} />
            </Line>
          ) : null}
        </>
      ) : null}
      <hr className="rule" />
      <div className="c small">Thank you</div>
    </article>
  );
}

function Line({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="row">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}
