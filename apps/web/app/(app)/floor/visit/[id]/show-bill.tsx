'use client';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { isLiveLine } from '@kanjo/core';
import type { VisitDetail } from '@/server/floor';
import { SAC, percent } from '@/components/kanjo/floor/bill-text';
import { groupLines, tableName } from '@/components/kanjo/floor/lines';
import { Money } from '@/components/kanjo/money';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

/**
 * The bill as the guest reads it, filling the screen so the phone can be turned round: the restaurant's name, the
 * business's legal name, address and GSTIN, SAC 996331, the bill's number once paid, the dishes, the taxable value,
 * CGST and SGST, any service charge, and the total. Every figure is the database's, and the rates printed are the
 * bill's own (those it was paid at). The staff's reasons for a discount stay on the staff's screens: the guest sees
 * "Discount".
 */
export function ShowBill({
  open,
  onOpenChange,
  d,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  d: VisitDetail;
}) {
  const { header: h, bill, visit } = d;
  const paid = visit.status === 'paid';
  const groups = groupLines(
    d.lines.filter((l) => isLiveLine(l.status)).map((l) => ({ ...l, status: 'served' as const })),
  );
  const half = bill ? bill.gst_rate_bp / 2 : 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-0 left-0 grid h-dvh w-screen max-w-none translate-x-0 translate-y-0 content-start gap-0 overflow-y-auto rounded-none border-0 bg-white p-0 text-neutral-950 data-[state=open]:zoom-in-100 sm:max-w-none"
      >
        <div className="sticky top-0 flex justify-end bg-white/95 px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-2">
          <Button
            variant="outline"
            size="lg"
            onClick={() => onOpenChange(false)}
            className="border-neutral-300 bg-white text-neutral-950 hover:bg-neutral-100"
          >
            <X aria-hidden />
            Close
          </Button>
        </div>
        <div className="mx-auto w-full max-w-xl px-6 pb-16">
          <div className="text-center">
            <DialogTitle className="text-3xl font-bold tracking-[-0.02em]">{h.tradeName}</DialogTitle>
            <DialogDescription className="mt-2 text-base text-neutral-700">
              {h.legalName}
              {h.address ? (
                <>
                  <br />
                  {h.address}
                </>
              ) : null}
            </DialogDescription>
            <p className="mt-1 text-base text-neutral-700">
              {h.gstin ? <>GSTIN {h.gstin}</> : 'GSTIN not given'} · SAC {SAC}
            </p>
          </div>

          <div className="mt-6 flex flex-wrap items-baseline justify-between gap-2 border-y border-neutral-300 py-3 text-lg">
            <span className="font-bold">{paid && h.gstin ? 'Tax invoice' : 'Bill'}</span>
            <span>
              {tableName(visit.tableLabel)}
              {visit.covers ? `, ${visit.covers} guests` : ''}
            </span>
            <span className="w-full text-base text-neutral-700">
              {visit.invoice_no ? (
                <>
                  Bill number <span className="font-semibold text-neutral-950">{visit.invoice_no}</span>
                  {visit.paidWhen ? `, ${visit.paidWhen}` : ''}
                </>
              ) : (
                'The bill number is given when it’s paid'
              )}
            </span>
          </div>

          <table className="mt-4 w-full text-lg">
            <thead className="sr-only">
              <tr>
                <th>Dish</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key} className="align-top">
                  <td className="py-1.5 pr-4">
                    {g.name}
                    <span className="block text-base text-neutral-600">
                      {g.ids.length} × <Money kobo={g.price_kobo} />
                    </span>
                  </td>
                  <td className="py-1.5 text-right">
                    <Money kobo={g.ids.length * g.price_kobo} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {bill ? (
            <dl className="mt-4 space-y-1.5 border-t border-neutral-300 pt-4 text-lg">
              <BillRow label="Dishes">
                <Money kobo={bill.dishes_kobo} />
              </BillRow>
              {bill.discounts_kobo ? (
                <BillRow label="Discount">
                  −<Money kobo={bill.discounts_kobo} />
                </BillRow>
              ) : null}
              {bill.service_kobo ? (
                <BillRow label={`Service charge ${percent(bill.service_charge_bp)}`}>
                  <Money kobo={bill.service_kobo} />
                </BillRow>
              ) : null}
              <BillRow label="Taxable value" strong>
                <Money kobo={bill.taxable_kobo} />
              </BillRow>
              <BillRow label={`CGST ${percent(half)}`}>
                <Money kobo={bill.cgst_kobo} />
              </BillRow>
              <BillRow label={`SGST ${percent(half)}`}>
                <Money kobo={bill.sgst_kobo} />
              </BillRow>
              <div className="flex items-baseline justify-between gap-4 border-t-2 border-neutral-950 pt-3">
                <dt className="text-2xl font-bold">Total</dt>
                <dd className="text-4xl font-bold tracking-[-0.03em]">
                  <Money kobo={bill.total_kobo} />
                </dd>
              </div>
              {paid && bill.tips_kobo ? (
                <BillRow label="Tips">
                  <Money kobo={bill.tips_kobo} />
                </BillRow>
              ) : null}
            </dl>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BillRow({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div
      className={
        strong ? 'flex items-baseline justify-between gap-4 font-semibold' : 'flex items-baseline justify-between gap-4'
      }
    >
      <dt>{label}</dt>
      <dd className="figures">{children}</dd>
    </div>
  );
}
