'use client';
import { useRef, useState, useTransition } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL, plainRupees, type PaymentMethod } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import type { PaymentPart, VisitDetail } from '@/server/floor';
import { newKey, paise, tableName } from '@/components/kanjo/floor/lines';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { Money } from '@/components/kanjo/money';
import { MoneyInput } from '@/components/kanjo/money-input';
import { Notice } from '@/components/kanjo/notice';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { SuccessMark } from '@/components/kanjo/success-mark';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { payBill } from '../../actions';

interface PartInput {
  method: PaymentMethod;
  amount: string;
  tip: string;
  tendered: string;
}
export interface Paid {
  invoice_no: string | null;
  total_kobo: number;
  change_kobo: number | null;
}

const MAX_PARTS = 8;
const blank = (amount: number): PartInput => ({
  method: 'cash',
  amount: amount > 0 ? plainRupees(amount) : '',
  tip: '',
  tendered: '',
});

/** One part read from what was typed: amounts in paise, or what's wrong with it. */
function readPart(p: PartInput): { part: PaymentPart; change: number | null } | { issue: string } {
  const amount = paise(p.amount);
  if (amount === null || amount <= 0) return { issue: 'Type the amount for each part, like 1,250 or 499.50.' };
  const tip = p.tip.trim() ? paise(p.tip) : 0;
  if (tip === null) return { issue: 'The tip is unclear. Type it like 100 or 49.50.' };
  if (p.method !== 'cash' || !p.tendered.trim())
    return { part: { method: p.method, amount_kobo: amount, tip_kobo: tip, tendered_kobo: null }, change: null };
  const given = paise(p.tendered);
  if (given === null) return { issue: 'The cash given is unclear. Type it like 2,000.' };
  if (given < amount + tip) return { issue: 'The cash given is less than the amount and the tip.' };
  return {
    part: { method: p.method, amount_kobo: amount, tip_kobo: tip, tendered_kobo: given },
    change: given - amount - tip,
  };
}

/**
 * Mount it afresh for each payment (a new `key`), so it starts from the bill as it is now.
 *
 * Taking payment: one part or several (Split), each cash, card, or UPI or transfer, each with its own tip; cash given
 * shows the change. What is left to pay is shown as parts are typed; Confirm sends the bill's rev as it was shown,
 * and a bill that changed since is refused and shown again. When the answer to Confirm was lost but the bill shows as
 * paid (the screen's feed caught up), the sheet shows it paid, with the change worked out from what was typed here.
 */
export function PaySheet({
  open,
  onOpenChange,
  d,
  onStale,
  onPaid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  d: VisitDetail;
  onStale: () => Promise<void>;
  onPaid: (p: Paid) => void;
}) {
  const live = { rev: d.visit.rev, total: d.bill?.total_kobo ?? 0 };
  const [shown, setShown] = useState(live);
  const [parts, setParts] = useState<PartInput[]>([blank(live.total)]);
  const [problem, setProblem] = useState<string | null>(null);
  const [paid, setPaid] = useState<Paid | null>(null);
  const [busy, start] = useTransition();
  const sent = useRef<{ sig: string; key: string } | null>(null);
  const table = tableName(d.visit.tableLabel);

  const reset = (to = live) => {
    setShown(to);
    setParts([blank(to.total)]);
    setProblem(null);
  };
  const change = (i: number, c: Partial<PartInput>) =>
    setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...c } : p)));

  const read = parts.map(readPart);
  const issue = read.find((r): r is { issue: string } => 'issue' in r)?.issue ?? null;
  const typed = parts.reduce((t, p) => t + (paise(p.amount) ?? 0), 0);
  const left = shown.total - typed;
  const tips = read.reduce((t, r) => t + ('part' in r ? r.part.tip_kobo : 0), 0);
  const changed = live.rev !== shown.rev;
  // Paid, but the answer never came (a dropped connection): the feed says the bill is closed. The change is shown only
  // when this sheet sent the payment; someone else's payment shows as paid with no change.
  const done: Paid | null =
    paid ??
    (d.visit.status !== 'open'
      ? {
          invoice_no: d.visit.invoice_no,
          total_kobo: d.bill?.total_kobo ?? shown.total,
          change_kobo: sent.current ? read.reduce((t, r) => t + ('part' in r ? (r.change ?? 0) : 0), 0) || null : null,
        }
      : null);

  const confirm = () =>
    start(async () => {
      setProblem(null);
      const ready = read.flatMap((r) => ('part' in r ? [r.part] : []));
      const sig = JSON.stringify({ rev: shown.rev, ready });
      if (sent.current?.sig !== sig) sent.current = { sig, key: newKey() };
      try {
        const r = await payBill(d.visit.id, shown.rev, ready, sent.current.key);
        if (!r.ok) {
          // Refused, so nothing was taken: if someone else takes the payment now, this sheet has no change to give back.
          sent.current = null;
          setProblem(
            r.stale ? 'The bill changed since it was shown. Check it with the guest, then confirm again.' : r.message,
          );
          await onStale();
          return;
        }
        const got = { invoice_no: r.invoice_no, total_kobo: r.total_kobo, change_kobo: r.change_kobo };
        setPaid(got);
        onPaid(got);
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[94dvh]">
        {done ? (
          <div className="mx-auto w-full max-w-lg px-5 pt-8 pb-6 text-center">
            <SuccessMark className="mx-auto" />
            <ResponsiveDialogTitle className="mt-4 text-2xl">
              Paid: <Money kobo={done.total_kobo} />
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription className="mt-1 text-base">
              {done.invoice_no ? `Bill number ${done.invoice_no}. ` : ''}
              {table} is free.
            </ResponsiveDialogDescription>
            {done.change_kobo ? (
              <p className="mt-6 rounded-xl bg-success-soft px-4 py-3 text-success" role="status">
                <span className="block text-sm font-semibold">Change to give back</span>
                <Money kobo={done.change_kobo} variant="hero" plain />
              </p>
            ) : null}
            <Button size="lg" className="mt-6 w-full" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Take payment: {table}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Total <Money kobo={shown.total} className="font-semibold text-foreground" />. Split it across methods if
                the guests pay in parts.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <ResponsiveDialogBody className="space-y-4">
              {changed ? (
                <Notice tone="wait" title="The bill changed since it was shown">
                  <span className="block">Show it to the guest again before taking payment.</span>
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => reset()}>
                    <RefreshCw aria-hidden />
                    Use the new bill
                  </Button>
                </Notice>
              ) : null}
              {parts.map((p, i) => {
                const r = read[i]!;
                const id = `pay-${i}`;
                return (
                  <fieldset key={i} className="space-y-3 rounded-2xl bg-card p-5">
                    <legend className="sr-only">Part {i + 1}</legend>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{parts.length > 1 ? `Part ${i + 1}` : 'Paid by'}</span>
                      {parts.length > 1 ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove part ${i + 1}`}
                          onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                    <Choice
                      value={p.method}
                      onValueChange={(m) =>
                        change(i, { method: m as PaymentMethod, tendered: m === 'cash' ? p.tendered : '' })
                      }
                      aria-label={`Part ${i + 1}: how it's paid`}
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <ChoiceItem key={m} value={m} className="px-2 text-sm sm:text-[0.9375rem]">
                          {m === 'upi_transfer' ? 'UPI or transfer' : PAYMENT_METHOD_LABEL[m]}
                        </ChoiceItem>
                      ))}
                    </Choice>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor={`${id}-amount`} className="font-semibold">
                          Amount
                        </Label>
                        <MoneyInput
                          id={`${id}-amount`}
                          className="mt-1.5"
                          value={p.amount}
                          onChange={(e) => change(i, { amount: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor={`${id}-tip`} className="font-semibold">
                          Tip (optional)
                        </Label>
                        <MoneyInput
                          id={`${id}-tip`}
                          className="mt-1.5"
                          value={p.tip}
                          onChange={(e) => change(i, { tip: e.target.value })}
                        />
                      </div>
                    </div>
                    {p.method === 'cash' ? (
                      <div>
                        <Label htmlFor={`${id}-given`} className="font-semibold">
                          Cash given (optional)
                        </Label>
                        <MoneyInput
                          id={`${id}-given`}
                          className="mt-1.5"
                          value={p.tendered}
                          onChange={(e) => change(i, { tendered: e.target.value })}
                        />
                        {'part' in r && r.change !== null ? (
                          <p className="mt-2 text-lg font-semibold" role="status">
                            Change: <Money kobo={r.change} />
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </fieldset>
                );
              })}
              <div className="flex items-center justify-between gap-3">
                <Button
                  variant="outline"
                  disabled={parts.length >= MAX_PARTS}
                  onClick={() => setParts((ps) => [...ps, blank(Math.max(0, left))])}
                >
                  <Plus aria-hidden />
                  Split
                </Button>
                <p className="text-right" role="status" aria-live="polite">
                  {left === 0 ? (
                    <span className="font-semibold text-success">Adds up to the total</span>
                  ) : left > 0 ? (
                    <>
                      Left to pay <Money kobo={left} className="font-semibold" />
                    </>
                  ) : (
                    <span className="font-semibold text-destructive">
                      <Money kobo={-left} plain /> more than the total
                    </span>
                  )}
                </p>
              </div>
              {tips ? (
                <p className="text-sm text-muted-foreground">
                  Tips on top: <Money kobo={tips} />
                </p>
              ) : null}
              {issue && parts.some((p) => p.amount.trim()) ? (
                <p className="text-sm font-medium text-destructive">{issue}</p>
              ) : null}
              {problem ? <Notice tone="stop">{problem}</Notice> : null}
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || left !== 0 || !!issue || d.readOnly || changed} onClick={confirm}>
                {busy ? <Spinner aria-hidden /> : null}Confirm <Money kobo={shown.total} />
              </Button>
            </ResponsiveDialogFooter>
          </div>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
