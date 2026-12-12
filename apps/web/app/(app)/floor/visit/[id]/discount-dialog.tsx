'use client';
import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { paise } from '@/components/kanjo/floor/lines';
import { ReasonDialog } from '@/components/kanjo/floor/reason-dialog';
import { MoneyInput } from '@/components/kanjo/money-input';
import { Label } from '@/components/ui/label';
import { askDiscount } from '../../actions';

/**
 * A discount on one dish (up to its price) or on the whole bill (up to the dishes' total), with a reason. It says
 * beforehand who decides: applied at once for a manager inside the business's limit (the owner, always), the owner
 * when the bill's discounts would pass the limit, otherwise the GM or the owner. The limit binds the bill, as in the
 * database: the discounts already approved or waiting on it (`alreadyKobo`) count with this one.
 */
export function DiscountDialog({
  open,
  onOpenChange,
  visitId,
  line,
  maxKobo,
  limitKobo,
  alreadyKobo,
  manager,
  owner,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  visitId: string;
  line: { id: number; name: string } | null;
  maxKobo: number;
  limitKobo: number;
  alreadyKobo: number;
  manager: boolean;
  owner: boolean;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    if (open) {
      setAmount('');
      setProblem(null);
    }
  }, [open]);

  const k = paise(amount);
  const over = k !== null && k + alreadyKobo > limitKobo;
  const tooBig = k !== null && k > maxKobo;
  const who = owner
    ? 'It applies at once.'
    : over
      ? `The bill's discounts would come to ${formatRupees((k ?? 0) + alreadyKobo)}, over the limit of ${formatRupees(limitKobo)}: the owner approves it.`
      : manager
        ? 'It applies at once.'
        : 'The GM or the owner approves it.';
  const atOnce = owner || (manager && !over);

  const ask = (reason: string) =>
    start(async () => {
      setProblem(null);
      if (k === null || k <= 0) {
        setProblem('Type the discount, like 100 or 49.50.');
        return;
      }
      try {
        const r = await askDiscount(visitId, line?.id ?? null, k, reason);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(
          r.status === 'approved'
            ? 'Discount applied'
            : r.needs_owner
              ? 'Sent to the owner to approve'
              : 'Sent to the GM or the owner to approve',
        );
        onOpenChange(false);
        onDone();
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  return (
    <ReasonDialog
      open={open}
      onOpenChange={onOpenChange}
      title={line ? `Discount: ${line.name}` : 'Discount on the bill'}
      description={`Up to ${formatRupees(maxKobo)}. ${who}`}
      placeholder="For example: the dish came late"
      confirm={atOnce ? 'Apply the discount' : 'Ask for the discount'}
      busy={busy}
      problem={problem ?? (tooBig ? `That is more than ${formatRupees(maxKobo)}.` : null)}
      onConfirm={ask}
      extraValid={k !== null && k > 0 && !tooBig}
    >
      <div>
        <Label htmlFor="discount-amount" className="font-semibold">
          Amount off
        </Label>
        <MoneyInput
          id="discount-amount"
          className="mt-2"
          size="lg"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        {k !== null && k > 0 && !tooBig ? <p className="mt-1.5 text-sm text-muted-foreground">{who}</p> : null}
      </div>
    </ReasonDialog>
  );
}
