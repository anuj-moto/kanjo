'use client';
import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, Pencil, Plus, Power, PowerOff, X } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_COUNTRY } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { PhoneField } from '@/components/kanjo/phone-field';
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
import type { SupplierInput, SupplierResult } from '@/server/suppliers';
import { editSupplier, forgetName, judgeSupplier, nameSupplier, proposeSupplier, switchSupplier } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

const blank: SupplierInput = { name: '', phone: '', country: DEFAULT_COUNTRY, contact: '', supplies: '', terms: '' };

function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (
    work: () => Promise<SupplierResult>,
    ok: (r: Extract<SupplierResult, { ok: true }>) => string,
    after: () => void,
  ) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await work();
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(ok(r));
        after();
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, setProblem, run };
}

function Fields({
  value,
  onChange,
  withName,
}: {
  value: SupplierInput;
  onChange: (v: SupplierInput) => void;
  withName: boolean;
}) {
  const f = (id: keyof SupplierInput, label: string, props: Record<string, string> = {}) => (
    <div key={id}>
      <Label htmlFor={`sup-${id}`} className="font-semibold">
        {label}
      </Label>
      <Input
        id={`sup-${id}`}
        className="mt-2"
        value={value[id]}
        onChange={(e) => onChange({ ...value, [id]: e.target.value })}
        {...props}
      />
    </div>
  );
  return (
    <div className="space-y-4">
      {withName ? f('name', 'Name', { placeholder: 'As the bills print it, like Bandra Gas Supplies' }) : null}
      {f('supplies', 'What they supply (optional)', { placeholder: 'Cooking gas refills' })}
      {f('contact', 'Contact (optional)', { placeholder: 'Suresh' })}
      <div>
        <Label htmlFor="sup-phone" className="font-semibold">
          WhatsApp number (optional)
        </Label>
        <PhoneField
          id="sup-phone"
          country={value.country ?? DEFAULT_COUNTRY}
          onCountry={(c) => onChange({ ...value, country: c })}
          value={value.phone}
          onValue={(p) => onChange({ ...value, phone: p })}
        />
      </div>
      {f('terms', 'Pay within, in days (optional)', { placeholder: '7', inputMode: 'numeric' })}
    </div>
  );
}

function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[92dvh]">
        <div className="mx-auto w-full max-w-lg overflow-y-auto">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <div className="px-5">{children}</div>
          <ResponsiveDialogFooter>{footer}</ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The owner's new supplier is live at once; the GM's waits for the owner. */
export function AddSupplier({ isOwner }: { isOwner: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(blank);
  const { busy, problem, setProblem, run } = useAct();
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setOpen(true);
          setValue(blank);
          setProblem(null);
        }}
      >
        <Plus aria-hidden />
        Add
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Add a supplier"
        description={
          isOwner
            ? 'They can be ordered from and paid at once.'
            : 'The owner approves a new supplier before it can be ordered from or paid.'
        }
        footer={
          <Button
            size="lg"
            disabled={busy || value.name.trim().length < 2}
            onClick={() =>
              run(
                () => proposeSupplier(value),
                (r) => (r.approval === 'pending' ? 'Sent to the owner for approval' : 'Supplier added'),
                () => setOpen(false),
              )
            }
          >
            {busy ? <Spinner aria-hidden /> : null}
            {isOwner ? 'Add supplier' : 'Send to the owner'}
          </Button>
        }
      >
        <Fields value={value} onChange={setValue} withName />
        {problem ? (
          <p role="alert" className="mt-3 text-sm font-medium text-destructive">
            {problem}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}

export function EditSupplier({ id, name, initial }: { id: string; name: string; initial: SupplierInput }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initial);
  const { busy, problem, setProblem, run } = useAct();
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Edit ${name}`}
        onClick={() => {
          setOpen(true);
          setValue(initial);
          setProblem(null);
        }}
      >
        <Pencil aria-hidden />
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={name}
        description="Contact details and payment terms. New bills are due after this many days unless a date is set."
        footer={
          <Button
            size="lg"
            disabled={busy}
            onClick={() =>
              run(
                () => editSupplier(id, value),
                () => 'Saved',
                () => setOpen(false),
              )
            }
          >
            {busy ? <Spinner aria-hidden /> : null}Save
          </Button>
        }
      >
        <Fields value={value} onChange={setValue} withName={false} />
        {problem ? (
          <p role="alert" className="mt-3 text-sm font-medium text-destructive">
            {problem}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}

export function DecideSupplier({ id, name }: { id: string; name: string }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const { busy, problem, run } = useAct();
  return (
    <div className="mt-3 grid grid-cols-2 gap-2">
      <Button
        disabled={busy}
        onClick={() =>
          run(
            () => judgeSupplier(id, true, ''),
            () => `${name} approved`,
            () => {},
          )
        }
      >
        {busy && !rejecting ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Approve
      </Button>
      <Button
        variant="outline"
        className="text-destructive hover:bg-danger-soft"
        disabled={busy}
        onClick={() => {
          setRejecting(true);
          setNote('');
        }}
      >
        <X aria-hidden />
        Reject
      </Button>
      {problem && !rejecting ? (
        <p role="alert" className="col-span-2 text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Sheet
        open={rejecting}
        onOpenChange={setRejecting}
        title={`Reject ${name}`}
        description="Say why, so the GM knows."
        footer={
          <Button
            size="lg"
            disabled={busy || !note.trim()}
            onClick={() =>
              run(
                () => judgeSupplier(id, false, note),
                () => 'Rejected',
                () => setRejecting(false),
              )
            }
          >
            {busy ? <Spinner aria-hidden /> : null}Reject
          </Button>
        }
      >
        <Label htmlFor="sup-reject" className="font-semibold">
          Note (needed)
        </Label>
        <Textarea
          id="sup-reject"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="For example: we already buy gas from Shree Gas Agency"
          className="mt-2"
        />
        {problem ? (
          <p role="alert" className="mt-2 text-sm font-medium text-destructive">
            {problem}
          </p>
        ) : null}
      </Sheet>
    </div>
  );
}

/** The names a supplier prints on its bills, so a reading matches it; and the owner's switch to stop buying from it. */
export function SupplierNames({
  id,
  names,
  owner,
  active,
}: {
  id: string;
  names: { id: number; alias: string }[];
  owner: boolean;
  active: boolean;
}) {
  const { busy, problem, run } = useAct();
  const [alias, setAlias] = useState('');
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {names.map((n) => (
          <span key={n.id} className="inline-flex items-center gap-1 rounded-md bg-muted py-1 pr-1 pl-3 text-sm">
            {n.alias}
            <button
              type="button"
              aria-label={`Forget the name ${n.alias}`}
              disabled={busy}
              className="grid size-6 place-items-center hover:bg-accent"
              onClick={() =>
                run(
                  () => forgetName(n.id),
                  () => 'Name removed',
                  () => {},
                )
              }
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          aria-label="Another name the bills print"
          placeholder="Another name the bills print"
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
        />
        <Button
          variant="outline"
          className="h-11"
          disabled={busy || alias.trim().length < 2}
          onClick={() =>
            run(
              () => nameSupplier(id, alias),
              () => 'Name added',
              () => setAlias(''),
            )
          }
        >
          Add
        </Button>
      </div>
      {owner ? (
        <Button
          size="sm"
          variant="ghost"
          className={active ? 'text-destructive' : 'text-brand'}
          disabled={busy}
          onClick={() =>
            run(
              () => switchSupplier(id, !active),
              () => (active ? 'Supplier switched off' : 'Supplier switched back on'),
              () => {},
            )
          }
        >
          {active ? (
            <>
              <PowerOff aria-hidden />
              Stop buying from them
            </>
          ) : (
            <>
              <Power aria-hidden />
              Buy from them again
            </>
          )}
        </Button>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
