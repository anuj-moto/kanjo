'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Spinner } from '@/components/ui/spinner';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { MoneyInput } from '@/components/kanjo/money-input';
import type { ActResult } from '@/server/month-reports';
import { saveStockCount, saveTallyLedgers } from '../actions';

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

/** The month-end count: the stock's value at cost, or (for the owner or accountant) the plain word that it wasn't counted. */
export function StockCountForm({ month, label, recount }: { month: string; label: string; recount: boolean }) {
  const { busy, problem, run } = useAct();
  const [counted, setCounted] = useState<'yes' | 'no'>('yes');
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const ready = counted === 'yes' ? !!value.trim() : note.trim().length >= 5;
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <Choice value={counted} onValueChange={(v) => setCounted(v as 'yes' | 'no')} aria-label="Was the stock counted?">
        <ChoiceItem value="yes">Counted</ChoiceItem>
        <ChoiceItem value="no">Not counted</ChoiceItem>
      </Choice>
      {counted === 'yes' ? (
        <div>
          <Label htmlFor="stock-value" className="font-semibold">
            Stock on hand at cost, end of {label}
          </Label>
          <MoneyInput
            id="stock-value"
            className="mt-2"
            placeholder="1,25,000"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            Food, drink and supplies in the stores and kitchen, at what they cost.
          </p>
        </div>
      ) : (
        <div>
          <Label htmlFor="stock-why" className="font-semibold">
            Why it wasn’t counted
          </Label>
          <Textarea
            id="stock-why"
            className="mt-2"
            rows={2}
            placeholder="Closed for renovation; stock was used up"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      )}
      {counted === 'yes' ? (
        <Input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      ) : null}
      <Button
        className="w-full"
        disabled={busy || !ready}
        onClick={() =>
          run(
            () => saveStockCount(month, counted === 'yes', value, note),
            'Saved',
            () => {
              setValue('');
              setNote('');
            },
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : null}
        {counted === 'yes' ? (recount ? 'Save the recount' : 'Save the count') : 'Mark not counted'}
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/** The company in Tally and each account's ledger name there. A name left blank uses the account's own. */
export function TallyNamesForm({
  company,
  accounts,
}: {
  company: string;
  accounts: { code: string; name: string; tally: string }[];
}) {
  const { busy, problem, run } = useAct();
  const [co, setCo] = useState(company);
  const [names, setNames] = useState<Record<string, string>>(
    Object.fromEntries(accounts.map((a) => [a.code, a.tally])),
  );
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <div>
        <Label htmlFor="tally-company" className="font-semibold">
          Company in Tally
        </Label>
        <Input
          id="tally-company"
          className="mt-2"
          placeholder="As Tally names it; blank for the company that is open"
          value={co}
          onChange={(e) => setCo(e.target.value)}
        />
      </div>
      <ul className="divide-y">
        {accounts.map((a) => (
          <li key={a.code} className="grid grid-cols-1 items-center gap-1.5 py-2.5 sm:grid-cols-[1fr_1fr] sm:gap-3">
            <Label htmlFor={`tally-${a.code}`} className="text-[0.9375rem] font-normal">
              <span className="mr-2 text-muted-foreground figures">{a.code}</span>
              {a.name}
            </Label>
            <Input
              id={`tally-${a.code}`}
              placeholder={a.name}
              value={names[a.code] ?? ''}
              onChange={(e) => setNames((x) => ({ ...x, [a.code]: e.target.value }))}
            />
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Supplier lines go to each supplier’s own ledger, by the supplier’s name here.
      </p>
      <Button className="w-full" disabled={busy} onClick={() => run(() => saveTallyLedgers(co, names), 'Saved')}>
        {busy ? <Spinner aria-hidden /> : null}Save the ledger names
      </Button>
      <Problem text={problem} />
    </div>
  );
}
