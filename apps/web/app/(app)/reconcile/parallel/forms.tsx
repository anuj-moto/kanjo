'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, FlaskConical, PenLine, Scale, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ReplayResult } from '@/server/parallel';
import { compareSheet, explainParallelDay, replaySheetNow, signParallelRun } from './actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmButton } from '@/components/kanjo/confirm-button';

const area = 'mt-2 font-mono';
const n = (k: number | null) => (k === null ? 'n/a' : formatRupees(k));

/** Paste the old sheet: compare it with the books (saved), or replay it through the posting rules (nothing saved). */
export function SheetPaste({ month }: { month: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [m, setM] = useState(month);
  const [csv, setCsv] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [replay, setReplay] = useState<Extract<ReplayResult, { ok: true }> | null>(null);
  const guard = (work: () => Promise<void>) =>
    start(async () => {
      setError(null);
      try {
        await work();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const compare = () =>
    guard(async () => {
      setReplay(null);
      const r = await compareSheet(m, csv);
      if (!r.ok) {
        setError(r.message);
        setProblems(r.problems ?? []);
        return;
      }
      setProblems(r.problems);
      toast.success(`${r.days} days compared${r.unread ? `; ${r.unread} lines couldn’t be read` : ''}`);
      router.refresh();
    });
  const run = () =>
    guard(async () => {
      const r = await replaySheetNow(csv);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      setReplay(r);
      setProblems(r.problems);
    });
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
        <div className="sm:w-56">
          <Label htmlFor="par-month" className="font-semibold">
            Month
          </Label>
          <Input id="par-month" type="month" className="mt-2" value={m} onChange={(e) => setM(e.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground sm:pb-2">
          The old sheet, as CSV: DAY, DESCRIPTION, AMOUNT, REMARKS.
        </p>
      </div>
      <Textarea
        aria-label="The old purchases sheet"
        rows={6}
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
        className={area}
        placeholder={
          'DAY,DESCRIPTION,AMOUNT,REMARKS\n26/10/2026,Fresh Farm Vegetables INV-4471,"86,500",\n...\n,TOTAL CREDIT,"2,74,900",\n,TOTAL CASH,"42,300",\n,TOTAL PURCHASE,"3,17,200",'
        }
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <Button disabled={busy || !csv.trim()} onClick={compare}>
          {busy ? <Spinner aria-hidden /> : <Scale aria-hidden />}Compare with the books
        </Button>
        <Button variant="outline" disabled={busy || !csv.trim()} onClick={run}>
          <FlaskConical aria-hidden />
          Replay (nothing saved)
        </Button>
      </div>
      {error ? <Notice tone="stop">{error}</Notice> : null}
      {problems.length ? (
        <ul className="space-y-1 rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
          {problems.map((p) => (
            <li key={p} className="flex gap-2">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {p}
            </li>
          ))}
        </ul>
      ) : null}
      {replay ? (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-semibold">
            {replay.agrees ? (
              <Status tone="ok">The posting rules land on the sheet’s totals</Status>
            ) : (
              <Status tone="stop">The replay doesn’t match the sheet</Status>
            )}
          </p>
          <table className="w-full text-left">
            <thead>
              <tr className="text-muted-foreground">
                <th className="font-medium" />
                <th className="font-medium">Sheet</th>
                <th className="font-medium">Replay</th>
              </tr>
            </thead>
            <tbody className="figures">
              <tr>
                <td>Credit</td>
                <td>{n(replay.sheet.credit)}</td>
                <td>{n(replay.ledger.credit)}</td>
              </tr>
              <tr>
                <td>Cash</td>
                <td>{n(replay.sheet.cash)}</td>
                <td>{n(replay.ledger.cash)}</td>
              </tr>
              <tr className="font-semibold">
                <td>Purchases</td>
                <td>{n(replay.sheet.purchase)}</td>
                <td>{n(replay.ledger.purchase)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-muted-foreground">
            Debits equal credits: {replay.ledger.balanced ? 'yes' : 'no'}. By supplier:{' '}
            {replay.bySupplier
              .slice(0, 6)
              .map((b) => `${b.name} ${formatRupees(b.amount)}`)
              .join(', ')}
            .
          </p>
          {replay.unmatched.length ? (
            <p className="text-warning">
              Credit rows with no matching supplier ({replay.unmatched.length}):{' '}
              {replay.unmatched.slice(0, 5).join('; ')}. Add the name the sheet uses to that supplier under Suppliers.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ExplainDay({ day }: { day: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [v, setV] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <Input
          aria-label="What caused the difference"
          placeholder="What caused the difference"
          value={v}
          onChange={(e) => setV(e.target.value)}
        />
        <Button
          className="h-11"
          disabled={busy || v.trim().length < 5}
          onClick={() =>
            start(async () => {
              setProblem(null);
              const r = await explainParallelDay(day, v);
              if (!r.ok) {
                setProblem(r.message);
                return;
              }
              toast.success('Explained');
              router.refresh();
            })
          }
        >
          Save
        </Button>
      </div>
      {problem ? (
        <p role="alert" className="mt-1 text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

export function SignRun({ streak, needed }: { streak: number; needed: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [note, setNote] = useState('');
  return (
    <div className="mt-3 space-y-2">
      <Input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <ConfirmButton
        size="lg"
        className="w-full"
        disabled={busy || streak < needed}
        onConfirm={() =>
          start(async () => {
            const r = await signParallelRun(note);
            if (!r.ok) {
              toast.error(r.message);
              return;
            }
            toast.success('Parallel run signed off. The owner has been told.');
            router.refresh();
          })
        }
        title="Sign off the parallel run?"
        confirm="Sign off"
        description={`${streak} clean days in a row are recorded as signed off, and the owner is told the old sheet can stop.`}
      >
        {busy ? <Spinner aria-hidden /> : streak >= needed ? <PenLine aria-hidden /> : <CircleCheck aria-hidden />}
        {streak >= needed ? `Sign off ${streak} clean days` : `${needed - streak} more clean days to sign off`}
      </ConfirmButton>
    </div>
  );
}
