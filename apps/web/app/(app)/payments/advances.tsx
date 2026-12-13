'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Camera, CircleCheck, HandCoins } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/kanjo/bill/lines';
import { Button } from '@/components/ui/button';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { newKey, shrinkPhoto } from '../receive/_flow/photo';
import { payAnAdvance, setAdvanceAgainstBill } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Combobox } from '@/components/kanjo/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { TillNote } from '@/components/kanjo/till-note';
import { MoneyInput } from '@/components/kanjo/money-input';

const pill =
  'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

/** Paying before any bill: only the owner, and only with the switch that says nothing is owed yet. */
export function AdvanceButton({ suppliers }: { suppliers: { id: string; name: string }[] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ key: '', supplierId: '', amount: '', method: 'bank', reference: '', confirmed: false });
  const [proof, setProof] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const [tillNote, setTillNote] = useState('');
  const pay = () =>
    start(async () => {
      setProblem(null);
      const fd = new FormData();
      Object.entries(f).forEach(([k, v]) => fd.set(k, k === 'confirmed' ? (v ? 'yes' : 'no') : String(v)));
      fd.set('tillNote', tillNote);
      if (proof) fd.set('proof', await shrinkPhoto(proof));
      try {
        const r = await payAnAdvance(fd);
        if (!r.ok) {
          if (r.till) setTill(r.message);
          else setProblem(r.message);
          return;
        }
        toast.success('Advance paid. It waits until you set it against a bill.');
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
          setF({ key: newKey(), supplierId: '', amount: '', method: 'bank', reference: '', confirmed: false });
          setProof(null);
          setProblem(null);
          setTill(null);
          setTillNote('');
          setOpen(true);
        }}
      >
        <HandCoins aria-hidden />
        Advance
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[92dvh]">
          <div className="mx-auto w-full max-w-lg overflow-y-auto">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Pay an advance</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Money paid before any bill. It sits on supplier advances until you set it against a bill.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-4 px-5">
              <div>
                <Label htmlFor="adv-supplier" className="font-semibold">
                  Supplier
                </Label>
                <Combobox
                  id="adv-supplier"
                  className="mt-2"
                  value={f.supplierId}
                  onValueChange={(supplierId) => setF({ ...f, supplierId })}
                  placeholder="Pick the supplier"
                  title="Supplier"
                  searchPlaceholder="Find a supplier"
                  emptyText="No supplier by that name."
                  options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
              <div>
                <Label htmlFor="adv-amount" className="font-semibold">
                  Amount
                </Label>
                <div className="relative">
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-3.5 mt-1 -translate-y-1/2 text-muted-foreground"
                  >
                    ₹
                  </span>
                  <Input
                    id="adv-amount"
                    inputMode="decimal"
                    className="mt-2 pl-8 text-lg font-semibold figures"
                    value={f.amount}
                    onChange={(e) => setF({ ...f, amount: e.target.value })}
                    placeholder="0"
                  />
                </div>
              </div>
              <ToggleGroup
                type="single"
                spacing={2}
                value={f.method}
                onValueChange={(m) => {
                  if (m) setF({ ...f, method: m });
                }}
                className="flex w-full"
              >
                <ToggleGroupItem value="bank" className={pill}>
                  Bank transfer
                </ToggleGroupItem>
                <ToggleGroupItem value="cash" className={pill}>
                  Cash
                </ToggleGroupItem>
              </ToggleGroup>
              <div>
                <Label htmlFor="adv-ref" className="font-semibold">
                  {f.method === 'bank' ? 'Bank reference' : 'Who took the cash'}
                </Label>
                <Input
                  id="adv-ref"
                  className="mt-2"
                  value={f.reference}
                  onChange={(e) => setF({ ...f, reference: e.target.value })}
                />
              </div>
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3">
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  aria-label="Attach the transfer screenshot"
                  onChange={(e) => setProof(e.target.files?.[0] ?? null)}
                />
                {proof ? (
                  <CircleCheck aria-hidden className="size-5 text-success" />
                ) : (
                  <Camera aria-hidden className="size-5 text-foreground" />
                )}
                <span className="text-sm font-medium">
                  {proof ? proof.name : 'Attach the transfer screenshot (optional)'}
                </span>
              </label>
              <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border bg-warning-soft px-4 py-3 text-warning">
                <span className="text-sm font-medium">
                  This is an advance: nothing is owed to{' '}
                  {suppliers.find((s) => s.id === f.supplierId)?.name ?? 'this supplier'} yet.
                </span>
                <Switch
                  checked={f.confirmed}
                  onCheckedChange={(c) => setF({ ...f, confirmed: c })}
                  aria-label="Confirm this is an advance"
                />
              </label>
              {till && f.method === 'cash' ? <TillNote message={till} value={tillNote} onChange={setTillNote} /> : null}
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={
                  busy ||
                  (!!till && f.method === 'cash' && !tillNote.trim()) ||
                  !f.confirmed ||
                  !f.supplierId ||
                  kobo(f.amount) === null ||
                  f.reference.trim().length < 2
                }
                onClick={pay}
              >
                {busy ? <Spinner aria-hidden /> : null}Pay {kobo(f.amount) ? formatRupees(kobo(f.amount)!) : ''} in
                advance
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

/** Sets what's left of an advance against one of the same supplier's open bills. */
export function UseAdvance({
  advanceId,
  left,
  bills,
}: {
  advanceId: number;
  left: number;
  bills: { documentId: number; invoiceNo: string | null; outstanding: number }[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [bill, setBill] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (id: number) => {
    setBill(id);
    const b = bills.find((x) => x.documentId === id)!;
    setAmount(formatRupees(Math.min(left, b.outstanding)).replace('₹', ''));
  };
  const run = () =>
    bill &&
    start(async () => {
      setProblem(null);
      try {
        const r = await setAdvanceAgainstBill(advanceId, bill, amount);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success('Set against the bill');
        setOpen(false);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  if (!bills.length) return <p className="mt-2 text-sm text-muted-foreground">No open bill from this supplier yet.</p>;
  return (
    <>
      <Button
        size="sm"
        className="mt-3"
        onClick={() => {
          setBill(null);
          setAmount('');
          setProblem(null);
          setOpen(true);
        }}
      >
        Set against a bill
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Set the advance against a bill</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>{formatRupees(left)} of the advance is left.</ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-3 px-5">
              <RadioGroup
                name="adv-bill"
                aria-label="The bill"
                value={bill ? String(bill) : ''}
                onValueChange={(v) => pick(Number(v))}
                className="gap-0 divide-y overflow-hidden rounded-xl border"
              >
                {bills.map((b) => (
                  <label
                    key={b.documentId}
                    className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/40 has-[[data-state=checked]]:bg-accent/60"
                  >
                    <RadioGroupItem value={String(b.documentId)} />
                    <span className="flex-1 font-medium">{b.invoiceNo ?? 'No invoice number'}</span>
                    <span className="text-sm text-muted-foreground">owes {formatRupees(b.outstanding)}</span>
                  </label>
                ))}
              </RadioGroup>
              {bill ? (
                <div>
                  <Label htmlFor="adv-use" className="font-semibold">
                    Amount
                  </Label>
                  <MoneyInput
                    id="adv-use"
                    className="mt-2"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>
              ) : null}
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || !bill || kobo(amount) === null} onClick={run}>
                {busy ? <Spinner aria-hidden /> : null}Set against the bill
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
