'use client';
import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PenLine } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ActResult } from '@/server/accountant';
import {
  explainDifference,
  explainStatementLine,
  matchStatementLine,
  pasteStatement,
  proposeOldTaxSplit,
  saveBankBalance,
  saveSupplierStatement,
  signTheMonth,
} from './actions';
import type { LegacyDay } from '@/server/tax-split';
import { Money } from '@/components/kanjo/money';
import { longDate } from '@/components/kanjo/format';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/kanjo/combobox';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { DateField } from '@/components/kanjo/date-field';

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
    <p role="alert" className="mt-2 text-sm font-medium text-destructive">
      {text}
    </p>
  ) : null;
const Busy = ({ busy, children }: { busy: boolean; children: ReactNode }) => (
  <>
    {busy ? <Spinner aria-hidden /> : null}
    {children}
  </>
);
const area = 'mt-2';

export function BankBalanceForm({ today }: { today: string }) {
  const { busy, problem, run } = useAct();
  const [asOf, setAsOf] = useState(today);
  const [balance, setBalance] = useState('');
  const [note, setNote] = useState('');
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="bank-asof" className="font-semibold">
            As of
          </Label>
          <DateField id="bank-asof" max={today} className="mt-2" value={asOf} onChange={setAsOf} />
        </div>
        <div>
          <Label htmlFor="bank-bal" className="font-semibold">
            Bank balance
          </Label>
          <Input
            id="bank-bal"
            inputMode="decimal"
            className="mt-2 figures"
            placeholder="85,37,950"
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
          />
        </div>
      </div>
      <Input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <Button
        className="w-full"
        disabled={busy || !balance.trim()}
        onClick={() =>
          run(
            () => saveBankBalance(asOf, balance, note),
            'Saved',
            () => {
              setBalance('');
              setNote('');
            },
          )
        }
      >
        <Busy busy={busy}>Compare with the books</Busy>
      </Button>
      <Problem text={problem} />
    </div>
  );
}

export function StatementPaste() {
  const { busy, problem, run } = useAct();
  const [csv, setCsv] = useState('');
  return (
    <div className="rounded-2xl bg-card p-5">
      <Label htmlFor="stmt-csv" className="font-semibold">
        Paste statement lines
      </Label>
      <p className="text-sm text-muted-foreground">
        One per line: date, description, amount (money out with a minus), reference.
      </p>
      <Textarea
        id="stmt-csv"
        rows={4}
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
        className={`${area} font-mono text-sm`}
        placeholder={
          '02/11/2026,Transfer to Coastal Seafood,-596000,UTR-1102\n03/11/2026,Card settlement,2397950,SET-1026'
        }
      />
      <Button
        className="mt-2 w-full"
        disabled={busy || !csv.trim()}
        onClick={() =>
          run(
            () => pasteStatement(csv),
            'Lines added',
            () => setCsv(''),
          )
        }
      >
        <Busy busy={busy}>Add the lines</Busy>
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/** An outgoing line: match it to the supplier payment it shows (that clears the payment), or explain it. */
export function LineActions({
  lineId,
  amount,
  payments,
}: {
  lineId: number;
  amount: number;
  payments: { id: number; label: string; amount: number }[];
}) {
  const { busy, problem, run } = useAct();
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const fits = payments.filter((p) => p.amount === -amount);
  return (
    <div className="mt-2 space-y-2">
      {fits.length && !noting ? (
        <div className="flex flex-wrap gap-2">
          {fits.map((p) => (
            <Button
              key={p.id}
              size="sm"
              disabled={busy}
              onClick={() => run(() => matchStatementLine(lineId, p.id), 'Matched: the payment is cleared')}
            >
              Match: {p.label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" className="text-brand" onClick={() => setNoting(true)}>
            Explain instead
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Input
            aria-label="What this line is"
            placeholder={
              amount < 0 ? 'For example: bank charges for October' : 'For example: guest transfer for a party'
            }
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button
            size="sm"
            className="h-11"
            disabled={busy || note.trim().length < 3}
            onClick={() => run(() => explainStatementLine(lineId, note), 'Explained')}
          >
            <Busy busy={busy}>Save</Busy>
          </Button>
        </div>
      )}
      <Problem text={problem} />
    </div>
  );
}

export function SupplierStatementForm({
  suppliers,
  today,
}: {
  suppliers: { id: string; name: string }[];
  today: string;
}) {
  const { busy, problem, run } = useAct();
  const [supplierId, setSupplierId] = useState('');
  const [periodEnd, setPeriodEnd] = useState(today);
  const [balance, setBalance] = useState('');
  const [note, setNote] = useState('');
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <Combobox
        aria-label="Supplier"
        value={supplierId}
        onValueChange={setSupplierId}
        placeholder="Pick the supplier"
        title="Supplier"
        searchPlaceholder="Find a supplier"
        emptyText="No supplier by that name."
        options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
      />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="ss-end" className="font-semibold">
            Statement to
          </Label>
          <DateField id="ss-end" max={today} className="mt-2" value={periodEnd} onChange={setPeriodEnd} />
        </div>
        <div>
          <Label htmlFor="ss-bal" className="font-semibold">
            They say the business owes
          </Label>
          <Input
            id="ss-bal"
            inputMode="decimal"
            className="mt-2 figures"
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
            placeholder="0"
          />
        </div>
      </div>
      <Input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <Button
        className="w-full"
        disabled={busy || !supplierId || !balance.trim()}
        onClick={() =>
          run(
            () => saveSupplierStatement(supplierId, periodEnd, balance, note),
            'Saved',
            () => {
              setBalance('');
              setNote('');
            },
          )
        }
      >
        <Busy busy={busy}>Compare with the ledger</Busy>
      </Button>
      <Problem text={problem} />
    </div>
  );
}

export function ExplainItem({ id, difference }: { id: number; difference: number }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState('');
  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <Input
          aria-label="What caused the difference"
          placeholder={`What caused the ${formatRupees(Math.abs(difference))}`}
          value={v}
          onChange={(e) => setV(e.target.value)}
        />
        <Button
          className="h-11"
          disabled={busy || v.trim().length < 5}
          onClick={() => run(() => explainDifference(id, v), 'Explained')}
        >
          <Busy busy={busy}>Save</Busy>
        </Button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

export function SignMonth({ month, label, owner }: { month: string; label: string; owner: boolean }) {
  const { busy, problem, run } = useAct();
  return (
    <div>
      <ConfirmButton
        size="lg"
        className="w-full"
        disabled={busy}
        onConfirm={() =>
          run(() => signTheMonth(month), owner ? `${label} is signed off` : 'Signed. The owner has been asked to sign.')
        }
        title={owner ? `Sign off ${label}?` : `Sign ${label}?`}
        confirm={owner ? 'Sign off' : 'Sign'}
        description={
          owner
            ? `${label} closes for good. Nothing can be posted to it afterwards.`
            : `The purchases sheet for ${label} is frozen as it is now, and the owner is asked to sign.`
        }
      >
        <Busy busy={busy}>
          <PenLine aria-hidden />
          {owner ? `Sign off ${label}` : `Sign ${label} and freeze the sheet`}
        </Busy>
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}

/**
 * The taxes posted before the split, moved once: the drafted days shown as drafted, the others typed here. Days left
 * blank stay for a later correction. The owner approves it in Adjustments; it posts on the day it is approved.
 */
export function OldTaxSplit({ days }: { days: LegacyDay[] }) {
  const { busy, problem, run } = useAct();
  const [typed, setTyped] = useState<Record<string, { cgst: string; sgst: string; vat: string; service: string }>>({});
  const set = (date: string, k: 'cgst' | 'sgst' | 'vat' | 'service', v: string) =>
    setTyped((x) => ({ ...x, [date]: { ...(x[date] ?? { cgst: '', sgst: '', vat: '', service: '' }), [k]: v } }));
  const drafted = days.filter((d) => d.split);
  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-xl border bg-card">
        {days.map((d) => (
          <li key={d.date} className="px-4 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{longDate(d.date)}</span>
              <Money kobo={d.moved} className="font-semibold" />
            </div>
            {d.split ? (
              <p className="mt-0.5 text-sm text-muted-foreground">
                CGST <Money kobo={d.split.cgst} />, SGST <Money kobo={d.split.sgst} />
                {d.split.vat ? (
                  <>
                    , VAT <Money kobo={d.split.vat} />
                  </>
                ) : null}
                {d.split.service ? (
                  <>
                    , service charge <Money kobo={d.split.service} />
                  </>
                ) : null}
                .{d.split.source === 'tables' ? ' From the day’s bills.' : ' From the report, read again.'}
              </p>
            ) : (
              <>
                <p className="mt-0.5 text-sm text-warning">{d.why}</p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(['cgst', 'sgst', 'vat', 'service'] as const).map((k) => (
                    <div key={k}>
                      <Label htmlFor={`old-${d.date}-${k}`} className="text-sm">
                        {k === 'service' ? 'Service charge' : k === 'vat' ? 'VAT' : k.toUpperCase()}
                      </Label>
                      <Input
                        id={`old-${d.date}-${k}`}
                        inputMode="decimal"
                        className="mt-1 figures"
                        placeholder="0"
                        value={typed[d.date]?.[k] ?? ''}
                        onChange={(e) => set(d.date, k, e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      <ConfirmButton
        className="w-full"
        disabled={busy}
        onConfirm={() =>
          run(
            () => proposeOldTaxSplit(Object.entries(typed).map(([date, t]) => ({ date, ...t }))),
            'Correction proposed',
          )
        }
        title="Propose the correction?"
        confirm="Propose"
        description={`${drafted.length} drafted ${drafted.length === 1 ? 'day' : 'days'} and any you typed go to the owner as one adjustment. Days left blank wait for later.`}
      >
        <Busy busy={busy}>Propose the correction</Busy>
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}
