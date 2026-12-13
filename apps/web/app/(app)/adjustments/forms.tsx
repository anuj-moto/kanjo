'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { ACCOUNTS, NEEDS_SUPPLIER, type AccountCode, formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/kanjo/bill/lines';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { LineInput } from '@/server/adjustments';
import { decide, propose } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/kanjo/combobox';

const blank = (): LineInput => ({ account: '', supplierId: '', debit: '', credit: '' });

/** A correcting entry: the accountant's waits for the owner; the owner's own posts at once, marked for the month-end list. */
export function ProposeAdjustment({ suppliers, owner }: { suppliers: { id: string; name: string }[]; owner: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineInput[]>([blank(), blank()]);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (i: number, p: Partial<LineInput>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const dr = lines.reduce((t, l) => t + (kobo(l.debit) ?? 0), 0),
    cr = lines.reduce((t, l) => t + (kobo(l.credit) ?? 0), 0);
  const send = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await propose(reason, lines);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(owner ? 'Adjustment posted' : 'Sent to the owner');
        setReason('');
        setLines([blank(), blank()]);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className="space-y-4 rounded-2xl bg-card p-5">
      <div>
        <Label htmlFor="adj-reason" className="font-semibold">
          Why the books need adjusting
        </Label>
        <Textarea
          id="adj-reason"
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: September stock count, inventory up ₹1,20,000"
          className="mt-2"
        />
      </div>
      {lines.map((l, i) => (
        <div key={i} className="space-y-2 rounded-lg bg-muted/50 p-3">
          <div className="flex gap-2">
            <Combobox
              aria-label={`Line ${i + 1} account`}
              value={l.account}
              onValueChange={(account) => set(i, { account })}
              className="min-w-0 flex-1"
              placeholder="Account"
              title="Account"
              searchPlaceholder="Account name or number"
              emptyText="No account by that name or number."
              options={Object.entries(ACCOUNTS).map(([code, a]) => ({ value: code, label: `${code} ${a.name}` }))}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove line ${i + 1}`}
              className="text-destructive"
              onClick={() => setLines(lines.filter((_, j) => j !== i))}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
          {NEEDS_SUPPLIER.has(l.account as AccountCode) ? (
            <Combobox
              aria-label={`Line ${i + 1} supplier`}
              value={l.supplierId}
              onValueChange={(supplierId) => set(i, { supplierId })}
              placeholder="Supplier"
              title="Supplier"
              searchPlaceholder="Find a supplier"
              emptyText="No supplier by that name."
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
            />
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Input
              aria-label={`Line ${i + 1} debit`}
              placeholder="Debit"
              inputMode="decimal"
              className="figures"
              value={l.debit}
              onChange={(e) => set(i, { debit: e.target.value })}
            />
            <Input
              aria-label={`Line ${i + 1} credit`}
              placeholder="Credit"
              inputMode="decimal"
              className="figures"
              value={l.credit}
              onChange={(e) => set(i, { credit: e.target.value })}
            />
          </div>
        </div>
      ))}
      <Button type="button" variant="ghost" className="text-brand" onClick={() => setLines([...lines, blank()])}>
        <Plus aria-hidden />
        Add a line
      </Button>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-muted px-3 py-2 text-sm">
        <span>Debits {formatRupees(dr)}</span>
        <span>Credits {formatRupees(cr)}</span>
        {dr && dr === cr ? <Status tone="ok">Balanced</Status> : <Status tone="stop">Must balance</Status>}
      </p>
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Button
        size="lg"
        className="w-full"
        disabled={busy || reason.trim().length < 5 || !dr || dr !== cr}
        onClick={send}
      >
        {busy ? <Spinner aria-hidden /> : null}
        {owner ? 'Post the adjustment' : 'Send to the owner'}
      </Button>
    </div>
  );
}

export function DecideAdjustment({ id }: { id: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const run = (approve: boolean) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await decide(id, approve, note);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(approve ? 'Adjustment posted' : 'Rejected');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className="mt-3 space-y-2">
      {rejecting ? (
        <div className="flex gap-2">
          <Input
            aria-label="Why it’s rejected"
            placeholder="Why it’s rejected"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button variant="destructive" disabled={busy || !note.trim()} onClick={() => run(false)}>
            Reject
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy} onClick={() => run(true)}>
            {busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Approve and post
          </Button>
          <Button
            variant="outline"
            className="text-destructive hover:bg-danger-soft"
            disabled={busy}
            onClick={() => setRejecting(true)}
          >
            <X aria-hidden />
            Reject
          </Button>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
