'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { CircleCheck, Info } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import {
  DetailsFields,
  LinesEditor,
  kobo,
  linesTotal,
  usedLines,
  lineIssue,
  type DetailsValue,
  type LineInput,
} from '@/components/kanjo/bill/fields';
import { ChecksList } from '@/components/kanjo/checks-list';
import { Money } from '@/components/kanjo/money';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { TypedResult } from '@/server/typed-bill';
import { newKey } from '../receive/_flow/photo';
import { sendTypedBill } from './actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/kanjo/combobox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export interface ExpectedOption {
  orderId: number;
  supplierId: string;
  label: string;
}
const field = 'mt-2';

/**
 * A bill typed in from the paper, for when a photo can't be taken. Same fields and checks as Receive; it then waits for
 * the GM (or the owner) before it goes into the books.
 */
export function TypedBillForm({
  suppliers,
  expected,
  initialKey,
  billDate,
  reviewer,
  readOnly,
  lineRounding,
}: {
  suppliers: { id: string; name: string }[];
  expected: ExpectedOption[];
  initialKey: string;
  billDate: string;
  reviewer: 'gm' | 'owner';
  readOnly: boolean;
  lineRounding: number; // the round-off the limits in force accept between the lines and the printed total
}) {
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [orderId, setOrderId] = useState<number | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [details, setDetails] = useState<DetailsValue>({ mode: null, invoiceNo: '', noInvoiceNo: false, billDate });
  const [lines, setLines] = useState<LineInput[]>([{ item: '', qty: '', unitPrice: '', amount: '' }]);
  const [discount, setDiscount] = useState('');
  const [vat, setVat] = useState('');
  const [total, setTotal] = useState('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<TypedResult | null>(null);

  const order = expected.find((e) => e.orderId === orderId) ?? null;
  const subtotal = linesTotal(lines);
  const computed = subtotal - (kobo(discount) ?? 0) + (kobo(vat) ?? 0);
  const printed = kobo(total);
  const problem = readOnly
    ? 'You are viewing as someone else, so sending is switched off.'
    : !(order || supplierId)
      ? 'Pick the supplier.'
      : !details.mode
        ? 'Say how it was paid.'
        : !details.noInvoiceNo && !details.invoiceNo.trim()
          ? 'Type the invoice number, or switch on “No invoice number printed”.'
          : printed === null
            ? 'Type the total printed on the bill.'
            : usedLines(lines).some((l) => lineIssue(l))
              ? 'Fix the lines marked in red.'
              : null;

  const send = () =>
    start(async () => {
      try {
        const r = await sendTypedBill({
          key,
          supplierId: order?.supplierId ?? supplierId,
          orderId,
          invoiceNo: details.invoiceNo,
          noInvoiceNo: details.noInvoiceNo,
          billDate: details.billDate,
          mode: details.mode ?? '',
          lines,
          discount,
          vat,
          total,
          note,
        });
        setResult(r);
        if (r.kind === 'sent') window.scrollTo({ top: 0 });
      } catch (e) {
        unstable_rethrow(e);
        toast.error(UNREACHABLE);
      }
    });
  const another = () => {
    setKey(newKey());
    setOrderId(null);
    setSupplierId('');
    setDetails({ mode: null, invoiceNo: '', noInvoiceNo: false, billDate });
    setLines([{ item: '', qty: '', unitPrice: '', amount: '' }]);
    setDiscount('');
    setVat('');
    setTotal('');
    setNote('');
    setResult(null);
  };

  if (result?.kind === 'sent') {
    return (
      <div className="rounded-2xl bg-card p-5">
        <span className="grid size-12 place-items-center rounded-md bg-success-soft text-success">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h2 className="mt-3 font-title text-lg font-semibold">
          Sent to {result.assignedRole === 'owner' ? 'the owner' : 'the GM'}
        </h2>
        <p className="mt-1 text-muted-foreground">
          It goes into the books once {result.assignedRole === 'owner' ? 'the owner checks' : 'the GM checks'} it.
          Adding the photos makes that quicker.
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {result.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <Button asChild size="lg" variant="outline">
            <Link href="/bills">Add photos in My bills</Link>
          </Button>
          <Button size="lg" onClick={another}>
            Type another bill
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <p className="flex gap-2 rounded-xl bg-brand-soft px-4 py-3 text-sm text-brand">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        No photo, so this bill waits for {reviewer === 'owner' ? 'the owner' : 'the GM'} before it goes into the books.
        You can add the photos later from My bills.
      </p>

      {expected.length ? (
        <div>
          <Label htmlFor="typed-order" className="text-base font-semibold">
            Delivery it came with
          </Label>
          <Select
            value={orderId === null ? 'none' : String(orderId)}
            onValueChange={(v) => setOrderId(v === 'none' ? null : Number(v))}
          >
            <SelectTrigger id="typed-order" className="mt-2 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Not from an order</SelectItem>
              {expected.map((e) => (
                <SelectItem key={e.orderId} value={String(e.orderId)}>
                  {e.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div>
        <Label htmlFor="typed-supplier" className="text-base font-semibold">
          Supplier
        </Label>
        <Combobox
          id="typed-supplier"
          className="mt-2"
          value={order ? order.supplierId : supplierId}
          disabled={!!order}
          onValueChange={setSupplierId}
          placeholder="Pick the supplier"
          title="Supplier"
          searchPlaceholder="Find a supplier"
          emptyText="No supplier by that name."
          options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
        />
        {order ? (
          <p className="mt-1.5 text-sm text-muted-foreground">From the order. The bill is checked against it.</p>
        ) : null}
      </div>

      <DetailsFields value={details} onChange={(p) => setDetails({ ...details, ...p })} />

      <div>
        <p className="mb-2 text-base font-semibold">Line items</p>
        <LinesEditor lines={lines} total={null} onLines={setLines} />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {(
          [
            ['typed-discount', 'Discount', discount, setDiscount],
            ['typed-vat', 'GST on the bill', vat, setVat],
            ['typed-total', 'Total printed on the bill', total, setTotal],
          ] as const
        ).map(([id, label, value, set]) => (
          <div key={id}>
            <Label htmlFor={id} className="font-semibold">
              {label}
            </Label>
            <div className="relative">
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3.5 mt-1 -translate-y-1/2 text-muted-foreground"
              >
                ₹
              </span>
              <Input
                id={id}
                inputMode="decimal"
                placeholder="0"
                value={value}
                onChange={(e) => set(e.target.value)}
                className={`mt-2 pl-8 figures ${id === 'typed-total' ? 'text-lg font-semibold' : ''}`}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-xl bg-muted px-4 py-3 text-sm">
        <span>
          Lines <Money kobo={subtotal} className="font-semibold" />
        </span>
        <span>
          Lines less discount, plus GST <Money kobo={computed} className="font-semibold" />
        </span>
        {printed === null ? (
          <span className="text-muted-foreground">Type the total on the bill</span>
        ) : !usedLines(lines).length ? (
          <span className="text-muted-foreground">No lines: only the total is checked</span>
        ) : Math.abs(printed - computed) <= lineRounding ? (
          <Status tone="ok">
            Matches the total{printed !== computed ? `, rounded by ${formatRupees(Math.abs(printed - computed))}` : ''}
          </Status>
        ) : (
          <Status tone="stop">
            {formatRupees(Math.abs(printed - computed))} {printed > computed ? 'more' : 'less'} on the bill
          </Status>
        )}
      </div>

      <div>
        <Label htmlFor="typed-note" className="font-semibold">
          Notes (optional)
        </Label>
        <Textarea
          id="typed-note"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="For example: driver had no printed copy; handwritten bill"
          className={field}
        />
      </div>

      {result?.kind === 'invalid' ? <Notice tone="stop">{result.message}</Notice> : null}
      {result?.kind === 'checked' ? (
        <div role="alert" className="space-y-2">
          <p className="font-medium text-destructive">This bill looks like one already in the books.</p>
          <ChecksList checks={result.outcome.checks} />
        </div>
      ) : null}

      <div>
        <Button size="lg" className="w-full" disabled={busy || !!problem} onClick={send}>
          {busy ? <Spinner aria-hidden /> : null}Send for review
        </Button>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {problem ?? `Checked now, then ${reviewer === 'owner' ? 'the owner' : 'the GM'} looks at it.`}
        </p>
      </div>
    </div>
  );
}
