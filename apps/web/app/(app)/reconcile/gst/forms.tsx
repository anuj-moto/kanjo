'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { formatRupees, parseRupees, splitGst } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { MoneyInput } from '@/components/kanjo/money-input';
import type { ActResult } from '@/server/month-reports';
import { saveBillGst, saveInputCredit } from '../actions';

function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (work: () => Promise<ActResult>, success: string, after?: () => void) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await work();
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(r.note ?? success);
        after?.();
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, run };
}
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-sm font-medium text-destructive">
      {text}
    </p>
  ) : null;

/** Whether the outlet claims input credit: a 5% restaurant can't; one charging 18% can. Applies to bills recorded from now on. */
export function InputCreditForm({ claims }: { claims: boolean }) {
  const { busy, problem, run } = useAct();
  return (
    <div className="space-y-2">
      <Choice
        value={claims ? 'yes' : 'no'}
        disabled={busy}
        aria-label="Does the outlet claim input credit?"
        onValueChange={(v) =>
          run(
            () => saveInputCredit(v === 'yes'),
            v === 'yes' ? 'Input credit is claimed from now on' : 'Input credit isn’t claimed from now on',
          )
        }
      >
        <ChoiceItem value="no">No: 5% GST</ChoiceItem>
        <ChoiceItem value="yes">Yes: 18% with credit</ChoiceItem>
      </Choice>
      <Problem text={problem} />
    </div>
  );
}

const rupees = (v: string) => {
  try {
    return v.trim() ? parseRupees(v) : 0;
  } catch {
    return null;
  }
};

/** The GST printed on one bill: its supplier's GSTIN, the taxable value, and the GST, within the state or from another. */
export function BillGstForm({
  documentId,
  amount,
  gstin: known,
}: {
  documentId: number;
  amount: number;
  gstin: string | null;
}) {
  const { busy, problem, run } = useAct();
  const [gstin, setGstin] = useState(known ?? '');
  const [where, setWhere] = useState<'in' | 'out'>('in');
  const [taxable, setTaxable] = useState('');
  const [gst, setGst] = useState('');
  const g = rupees(gst),
    t = rupees(taxable);
  const split = where === 'in' && g ? splitGst(g) : null;
  const left = t !== null && g !== null && (t || g) ? amount - t - g : null;
  return (
    <div className="mt-3 space-y-3 rounded-xl bg-muted/50 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`gstin-${documentId}`} className="font-semibold">
            Supplier’s GSTIN
          </Label>
          <Input
            id={`gstin-${documentId}`}
            className="mt-2 uppercase figures"
            maxLength={15}
            placeholder="27AAAAA0000A1Z5"
            value={gstin}
            onChange={(e) => setGstin(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor={`taxable-${documentId}`} className="font-semibold">
            Taxable value
          </Label>
          <MoneyInput
            id={`taxable-${documentId}`}
            className="mt-2"
            value={taxable}
            onChange={(e) => setTaxable(e.target.value)}
          />
        </div>
      </div>
      <Choice value={where} onValueChange={(v) => setWhere(v as 'in' | 'out')} aria-label="Where the supplier is">
        <ChoiceItem value="in">CGST and SGST</ChoiceItem>
        <ChoiceItem value="out">IGST</ChoiceItem>
      </Choice>
      <div>
        <Label htmlFor={`gst-${documentId}`} className="font-semibold">
          {where === 'in' ? 'GST on the bill, CGST and SGST together' : 'IGST on the bill'}
        </Label>
        <MoneyInput id={`gst-${documentId}`} className="mt-2" value={gst} onChange={(e) => setGst(e.target.value)} />
        {split ? (
          <p className="mt-1.5 text-sm text-muted-foreground">
            CGST {formatRupees(split.cgst)}, SGST {formatRupees(split.sgst)}.
          </p>
        ) : null}
        {left !== null && left > 0 ? (
          <p className="mt-1.5 text-sm text-muted-foreground">
            The other {formatRupees(left)} of the bill is exempt items or charges, without GST.
          </p>
        ) : null}
      </div>
      <Button
        className="w-full"
        disabled={busy || !taxable.trim() || !gst.trim()}
        onClick={() =>
          run(
            () =>
              saveBillGst({
                documentId,
                gstin,
                taxable,
                cgst: split ? String(split.cgst / 100) : '',
                sgst: split ? String(split.sgst / 100) : '',
                igst: where === 'out' ? gst : '',
              }),
            'Saved',
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : null}Save the bill’s GST
      </Button>
      <Problem text={problem} />
    </div>
  );
}
