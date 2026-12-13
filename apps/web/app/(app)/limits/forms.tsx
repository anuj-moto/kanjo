'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { PenLine } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { proposeLimits, signLimits } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { DateField } from '@/components/kanjo/date-field';

export interface Field {
  key: string;
  label: string;
  unit: string;
  value: string;
}
const UNIT_WORDS: Record<string, string> = { '₹': 'in rupees', '%': 'in percent', days: 'in days' };

/** New limits: a new version, starting on a chosen day, in force only once the owner and the accountant have both signed. */
export function ProposeLimits({ fields, nextVersion, today }: { fields: Field[]; nextVersion: string; today: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(fields.map((f) => [f.key, f.value])));
  const [version, setVersion] = useState(nextVersion);
  const [from, setFrom] = useState(today);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const send = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await proposeLimits(version, from, values, note);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(`${version} proposed and signed by you. It applies once the other signs.`);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className="space-y-4 rounded-2xl bg-card p-5">
      {fields.map((f) => (
        <div key={f.key} className="flex items-center gap-3">
          {/* The unit beside the box is drawn, not read out, so the label carries it for screen readers. */}
          <Label htmlFor={`lim-${f.key}`} className="min-w-0 flex-1 text-[0.9375rem] leading-snug">
            {f.label}
            <span className="sr-only">{UNIT_WORDS[f.unit] ? `, ${UNIT_WORDS[f.unit]}` : ''}</span>
          </Label>
          <div className="relative w-36 shrink-0">
            {f.unit === '₹' ? (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
              >
                ₹
              </span>
            ) : null}
            <Input
              id={`lim-${f.key}`}
              inputMode="decimal"
              className={`text-right figures ${f.unit === '₹' ? 'pl-7' : 'pr-14'}`}
              value={values[f.key]}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
            {f.unit !== '₹' ? (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground"
              >
                {f.unit}
              </span>
            ) : null}
          </div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-3 border-t pt-4">
        <div>
          <Label htmlFor="lim-version" className="font-semibold">
            Version
          </Label>
          <Input id="lim-version" className="mt-2" value={version} onChange={(e) => setVersion(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="lim-from" className="font-semibold">
            Applies from
          </Label>
          <DateField id="lim-from" min={today} className="mt-2" value={from} onChange={setFrom} />
        </div>
      </div>
      <Input
        aria-label="Why the limits change"
        placeholder="Why (optional), for example: prices up across the market"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Button size="lg" className="w-full" disabled={busy} onClick={send}>
        {busy ? <Spinner aria-hidden /> : <PenLine aria-hidden />}Propose and sign
      </Button>
    </div>
  );
}

export function SignLimits({ version }: { version: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <Button
      className="mt-3 w-full"
      disabled={busy}
      onClick={() =>
        start(async () => {
          try {
            const r = await signLimits(version);
            if (!r.ok) {
              toast.error(r.message);
              return;
            }
            toast.success(`${version} signed`);
            router.refresh();
          } catch {
            toast.error(UNREACHABLE);
          }
        })
      }
    >
      {busy ? <Spinner aria-hidden /> : <PenLine aria-hidden />}Sign {version}
    </Button>
  );
}
