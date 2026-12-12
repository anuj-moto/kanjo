'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock, Camera, CircleCheck, Landmark, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/kanjo/bill/lines';
import { Button } from '@/components/ui/button';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { newKey, shrinkPhoto } from '../receive/_flow/photo';
import { changeDueDate, paySupplier } from './actions';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';
import { Checkbox } from '@/components/ui/checkbox';
import { SuccessMark } from '@/components/kanjo/success-mark';
import { Money } from '@/components/kanjo/money';
import { TillNote } from '@/components/kanjo/till-note';
import { DateField } from '@/components/kanjo/date-field';

export interface OpenBill {
  documentId: number;
  invoiceNo: string | null;
  outstanding: number;
  dueLabel: string;
}
const rupees = (k: number) => formatRupees(k).replace('₹', '');

/** The owner pays one supplier against the bills they tick: never more than each still owes. A screenshot is optional. */
export function PayButton({
  supplierId,
  supplierName,
  bills,
  focus,
}: {
  supplierId: string;
  supplierName: string;
  bills: OpenBill[];
  focus: number;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [method, setMethod] = useState<'bank' | 'cash'>('bank');
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const [tillNote, setTillNote] = useState('');
  const [paid, setPaid] = useState<{ total: number; method: 'bank' | 'cash'; reference: string; bills: number } | null>(
    null,
  );

  const total = Object.values(amounts).reduce((t, a) => t + (kobo(a) ?? 0), 0);
  const over = bills.find((b) => (kobo(amounts[b.documentId] ?? '') ?? 0) > b.outstanding);
  const begin = () => {
    setAmounts({ [focus]: rupees(bills.find((b) => b.documentId === focus)?.outstanding ?? 0) });
    setMethod('bank');
    setReference('');
    setProof(null);
    setProblem(null);
    setTill(null);
    setTillNote('');
    setPaid(null);
    setKey(newKey());
    setOpen(true);
  };
  // The screen catches up once the receipt is closed, however it's closed, so the receipt isn't lost with its row.
  const close = () => {
    setOpen(false);
    if (paid) router.refresh();
  };
  const pay = () =>
    start(async () => {
      setProblem(null);
      const fd = new FormData();
      fd.set('key', key);
      fd.set('supplierId', supplierId);
      fd.set('method', method);
      fd.set('reference', reference);
      fd.set('tillNote', tillNote);
      fd.set(
        'allocations',
        JSON.stringify(
          Object.entries(amounts)
            .filter(([, a]) => a.trim())
            .map(([id, amount]) => ({ documentId: Number(id), amount })),
        ),
      );
      if (proof) fd.set('proof', await shrinkPhoto(proof));
      try {
        const r = await paySupplier(fd);
        if (!r.ok) {
          if (r.till) setTill(r.message);
          else setProblem(r.message);
          return;
        }
        setPaid({ total, method, reference, bills: Object.values(amounts).filter((a) => a.trim()).length });
      } catch {
        toast.error(UNREACHABLE);
      }
    });

  return (
    <>
      <Button size="sm" onClick={begin}>
        <Wallet aria-hidden />
        Pay
      </Button>
      <ResponsiveDialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())} repositionInputs={false}>
        <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[92dvh]">
          {paid ? (
            <PaidView supplierName={supplierName} paid={paid} onDone={close} />
          ) : (
            <div className="mx-auto w-full max-w-lg overflow-y-auto">
              <ResponsiveDialogHeader>
                <ResponsiveDialogTitle>Pay {supplierName}</ResponsiveDialogTitle>
                <ResponsiveDialogDescription>
                  Tick the bills this payment covers. It posts at once, and the GM is told.
                </ResponsiveDialogDescription>
              </ResponsiveDialogHeader>
              <div className="space-y-5 px-5">
                <ul className="divide-y rounded-xl border">
                  {bills.map((b) => {
                    const on = amounts[b.documentId] !== undefined;
                    return (
                      <li key={b.documentId} className="flex items-center gap-3 px-3 py-3">
                        <Checkbox
                          aria-label={`Pay ${b.invoiceNo ?? 'bill'}`}
                          checked={on}
                          onCheckedChange={(c) =>
                            setAmounts((a) => {
                              const n = { ...a };
                              if (c === true) n[b.documentId] = rupees(b.outstanding);
                              else delete n[b.documentId];
                              return n;
                            })
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{b.invoiceNo ?? 'No invoice number'}</span>
                          <span className="block text-sm text-muted-foreground">
                            Owes {formatRupees(b.outstanding)}, {b.dueLabel}
                          </span>
                        </span>
                        {on ? (
                          <Input
                            aria-label={`Amount for ${b.invoiceNo ?? 'bill'}`}
                            inputMode="decimal"
                            className="w-28 px-3 figures"
                            value={amounts[b.documentId]}
                            onChange={(e) => setAmounts((a) => ({ ...a, [b.documentId]: e.target.value }))}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {over ? (
                  <p className="text-sm font-medium text-destructive">
                    {over.invoiceNo ?? 'A bill'} owes only {formatRupees(over.outstanding)}.
                  </p>
                ) : null}
                <fieldset>
                  <legend className="mb-2 font-semibold">How was it paid?</legend>
                  <ToggleGroup
                    type="single"
                    spacing={2}
                    value={method}
                    onValueChange={(m) => {
                      if (m) {
                        setMethod(m as 'bank' | 'cash');
                        if (m === 'bank') setTill(null);
                      }
                    }}
                    className="flex w-full"
                  >
                    <ToggleGroupItem
                      value="bank"
                      className="h-12 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                    >
                      <Landmark aria-hidden />
                      Bank transfer
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="cash"
                      className="h-12 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                    >
                      <Wallet aria-hidden />
                      Cash
                    </ToggleGroupItem>
                  </ToggleGroup>
                </fieldset>
                <div>
                  <Label htmlFor="pay-ref" className="font-semibold">
                    {method === 'bank' ? 'Bank reference' : 'Who took the cash'}
                  </Label>
                  <Input
                    id="pay-ref"
                    className="mt-2"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder={
                      method === 'bank'
                        ? 'From the transfer, like UTR 4021 8834 1022'
                        : 'For example: paid to Ravi at the gate'
                    }
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3.5 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    aria-label="Attach the payment screenshot"
                    onChange={(e) => setProof(e.target.files?.[0] ?? null)}
                  />
                  <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
                    {proof ? <CircleCheck aria-hidden className="size-5" /> : <Camera aria-hidden className="size-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">
                      {proof ? 'Screenshot attached' : 'Attach the transfer screenshot'}
                    </span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {proof ? proof.name : 'Optional. Without it, the payment is cleared by hand.'}
                    </span>
                  </span>
                </label>
                {till && method === 'cash' ? <TillNote message={till} value={tillNote} onChange={setTillNote} /> : null}
                {problem ? <Notice tone="stop">{problem}</Notice> : null}
              </div>
              <ResponsiveDialogFooter>
                <Button
                  size="lg"
                  disabled={
                    busy ||
                    !total ||
                    !!over ||
                    reference.trim().length < 2 ||
                    (!!till && method === 'cash' && !tillNote.trim())
                  }
                  onClick={pay}
                >
                  {busy ? <Spinner aria-hidden /> : null}Pay {formatRupees(total)}
                </Button>
              </ResponsiveDialogFooter>
            </div>
          )}
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

/** After paying: the amount, who, from where, the reference, then Done. */
function PaidView({
  supplierName,
  paid,
  onDone,
}: {
  supplierName: string;
  paid: { total: number; method: 'bank' | 'cash'; reference: string; bills: number };
  onDone: () => void;
}) {
  const rows: [string, string][] = [
    ['To', supplierName],
    ['From', paid.method === 'bank' ? 'Bank transfer' : 'Cash'],
    [paid.method === 'bank' ? 'Reference' : 'Taken by', paid.reference],
    ['Bills covered', String(paid.bills)],
    ['In the books', 'Now; the GM is told'],
  ];
  return (
    <div className="mx-auto w-full max-w-lg">
      <ResponsiveDialogHeader className="items-center pt-6 text-center">
        <SuccessMark />
        <ResponsiveDialogTitle className="mt-3 text-[1.75rem]">Payment sent</ResponsiveDialogTitle>
        <ResponsiveDialogDescription className="sr-only">
          {formatRupees(paid.total)} paid to {supplierName}.
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody>
        <div className="rounded-2xl border">
          <div className="border-b px-5 py-5 text-center">
            <Money kobo={paid.total} variant="hero" />
          </div>
          <dl className="space-y-3 px-5 py-4 text-[0.9375rem]">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="truncate text-right font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button size="lg" onClick={onDone}>
          Done
        </Button>
      </ResponsiveDialogFooter>
    </div>
  );
}

export function DueDateButton({
  documentId,
  current,
  min,
  label,
}: {
  documentId: number;
  current: string | null;
  min: string;
  label: string;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [due, setDue] = useState(current ?? '');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await changeDueDate(documentId, due, note);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success('Due date saved');
        setOpen(false);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setDue(current ?? '');
          setNote('');
          setProblem(null);
          setOpen(true);
        }}
      >
        <CalendarClock aria-hidden />
        Due date
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Due date: {label}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                The owner is reminded from the day before until it’s paid.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-4 px-5">
              <div>
                <Label htmlFor="due-date" className="font-semibold">
                  Due on
                </Label>
                <DateField id="due-date" min={min} className="mt-2" value={due} onChange={setDue} />
              </div>
              <div>
                <Label htmlFor="due-note" className="font-semibold">
                  Note (optional)
                </Label>
                <Input
                  id="due-note"
                  className="mt-2"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="For example: agreed with Ramesh by phone"
                />
              </div>
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || !due} onClick={save}>
                {busy ? <Spinner aria-hidden /> : null}Save due date
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
