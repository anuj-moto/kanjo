'use client';
import { useActionState, useEffect, useState, useTransition } from 'react';
import { KeyRound, Pause, Play, Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import {
  addOutletAction,
  newOwnerPinAction,
  saveSettingsAction,
  setSalesSourceAction,
  setStatusAction,
} from '@/app/platform/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { Notice } from '@/components/kanjo/notice';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from '@/components/kanjo/responsive-dialog';
import type { NewPin } from '@/server/platform/businesses';
import { BusinessFields, type BusinessValues, type RateOption, type RequiredNumbers } from '../../business-fields';
import { TemporaryPin } from '../../temporary-pin';

/** The business's settings, saved together. The service charge and the discount limit can't be left blank. */
export function SettingsForm({
  businessId,
  initial,
  states,
  rates,
  sampleGstin,
  requiredNumbers,
}: {
  businessId: string;
  initial: BusinessValues;
  states: readonly string[];
  rates: readonly RateOption[];
  sampleGstin: string;
  requiredNumbers: RequiredNumbers;
}) {
  const [state, action, busy] = useActionState(saveSettingsAction, null);
  useEffect(() => {
    if (state?.ok) toast.success('Settings saved');
  }, [state]);
  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="business" value={businessId} />
      <BusinessFields
        full
        initial={initial}
        states={states}
        rates={rates}
        sampleGstin={sampleGstin}
        requiredNumbers={requiredNumbers}
      />
      {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy}>
        {busy ? <Spinner aria-hidden /> : <Save aria-hidden />}Save settings
      </Button>
    </form>
  );
}

/**
 * Where an outlet's sales come from: another POS, or its own tables (the floor: guests order by QR code, waiters serve,
 * kitchen and bar screens, GST bills). Choosing the other one asks first, then saves. The page shows the saved choice,
 * so "Not now" leaves the outlet as it was.
 */
export function SalesSource({
  outletId,
  value,
  floorLabel,
}: {
  outletId: string;
  value: 'pos_report' | 'tables';
  floorLabel: string;
}) {
  const [asked, setAsked] = useState<'pos_report' | 'tables' | null>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toTables = asked === 'tables';
  const close = () => {
    setAsked(null);
    setError(null);
  };
  const save = () =>
    start(async () => {
      if (!asked) return;
      setError(null);
      const r = await setSalesSourceAction(outletId, asked);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      close();
      toast.success(
        asked === 'tables' ? 'The outlet now runs its own tables' : 'The outlet now takes its sales from another POS',
      );
    });
  return (
    <>
      <RadioGroup
        value={value}
        disabled={busy}
        aria-label="Where its sales come from"
        className="mt-3 gap-2.5"
        onValueChange={(next) => {
          if (next !== value && (next === 'pos_report' || next === 'tables')) {
            setError(null);
            setAsked(next);
          }
        }}
      >
        <div className="flex items-center gap-2.5">
          <RadioGroupItem id={`${outletId}-pos`} value="pos_report" />
          <Label htmlFor={`${outletId}-pos`} className="font-medium">
            Another POS
          </Label>
        </div>
        <div className="flex items-center gap-2.5">
          <RadioGroupItem id={`${outletId}-floor`} value="tables" />
          <Label htmlFor={`${outletId}-floor`} className="font-medium">
            {floorLabel}
          </Label>
        </div>
      </RadioGroup>
      <ResponsiveDialog
        open={asked !== null}
        onOpenChange={(o) => {
          if (!o && !busy) close();
        }}
      >
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>
              {toTables ? `Switch this outlet to ${floorLabel}?` : 'Switch this outlet to another POS?'}
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {toTables
                ? 'Its people will see the floor screens: tables, the menu, guests’ orders, the kitchen and bar, and table bills. Its sales will come from its own table bills, not from another POS’s report. Every day with sales must be closed first.'
                : 'Its people will stop seeing the floor screens, and its sales will come from another POS’s report again. Open tables must be paid, and every day with sales closed, first.'}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {error ? (
            <ResponsiveDialogBody className="pb-4">
              <Notice tone="stop">{error}</Notice>
            </ResponsiveDialogBody>
          ) : null}
          <ResponsiveDialogFooter>
            <Button disabled={busy} onClick={save}>
              {busy ? <Spinner aria-hidden /> : null}
              {toTables ? 'Switch to tables' : 'Switch to another POS'}
            </Button>
            <ResponsiveDialogClose asChild>
              <Button variant="ghost" disabled={busy}>
                Not now
              </Button>
            </ResponsiveDialogClose>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

/** Another outlet for the business. */
export function AddOutletForm({ businessId }: { businessId: string }) {
  const [state, action, busy] = useActionState(addOutletAction, null);
  const [name, setName] = useState('');
  useEffect(() => {
    if (state?.ok) {
      setName('');
      toast.success('Outlet added');
    }
  }, [state]);
  return (
    <form action={action} className="mt-4 rounded-2xl bg-card p-4 sm:p-5">
      <input type="hidden" name="business" value={businessId} />
      <Label htmlFor="new-outlet" className="font-semibold">
        Add an outlet
      </Label>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <Input
          id="new-outlet"
          name="name"
          required
          maxLength={60}
          autoComplete="off"
          placeholder="For example, Spice Route Powai"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" className="shrink-0" disabled={busy || name.trim().length < 2}>
          {busy ? <Spinner aria-hidden /> : <Plus aria-hidden />}Add outlet
        </Button>
      </div>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Its sales come from another POS until you choose its own tables above. The owner fills in its details and team.
      </p>
      {state && !state.ok ? (
        <Notice tone="stop" className="mt-3">
          {state.message}
        </Notice>
      ) : null}
    </form>
  );
}

/** "New temporary PIN" for an owner: asks once, then shows the PIN this once. */
export function OwnerPin({
  businessId,
  personId,
  name,
  phone,
}: {
  businessId: string;
  personId: string;
  name: string;
  phone: string;
}) {
  const [busy, start] = useTransition();
  const [result, setResult] = useState<NewPin | null>(null);
  const give = () =>
    start(async () => {
      setResult(await newOwnerPinAction(businessId, personId));
    });
  if (result?.ok)
    return (
      <div className="mt-4">
        <TemporaryPin pin={result.pin} owner={name} phone={phone} />
      </div>
    );
  return (
    <div className="mt-3 space-y-3">
      {result ? <Notice tone="stop">{result.message}</Notice> : null}
      <ConfirmButton
        variant="outline"
        size="sm"
        disabled={busy}
        title={`A new temporary PIN for ${name}?`}
        description={`Their current PIN stops working. They sign in with the new one, then choose their own. Use it when they are locked out or have lost their PIN.`}
        confirm="Make a new PIN"
        onConfirm={give}
      >
        {busy ? <Spinner aria-hidden /> : <KeyRound aria-hidden />}New temporary PIN
      </ConfirmButton>
    </div>
  );
}

/**
 * Suspend, with a reason, or reactivate. While a business is suspended nobody in it can sign in or change anything;
 * its data stays as it is.
 */
export function StatusChange({
  businessId,
  name,
  status,
}: {
  businessId: string;
  name: string;
  status: 'active' | 'suspended';
}) {
  const suspend = status === 'active';
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await setStatusAction(businessId, suspend ? 'suspended' : 'active', reason);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      setOpen(false);
      setReason('');
      setError(null);
      toast.success(suspend ? `${name} is suspended` : `${name} is active again`);
    });
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setError(null);
      }}
    >
      <ResponsiveDialogTrigger asChild>
        <Button
          variant={suspend ? 'outline' : 'default'}
          className={
            suspend ? 'border-destructive/30 text-destructive hover:bg-danger-soft hover:text-destructive' : undefined
          }
        >
          {suspend ? <Pause aria-hidden /> : <Play aria-hidden />}
          {suspend ? 'Suspend the business' : 'Reactivate'}
        </Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{suspend ? `Suspend ${name}?` : `Reactivate ${name}?`}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {suspend
              ? 'Everyone in the business is stopped at once: they can’t sign in or change anything. Nothing is deleted, and you can reactivate it at any time.'
              : 'Everyone in the business can sign in and work again, with the access they had.'}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-3 pb-4">
          <Label htmlFor="status-reason" className="font-semibold">
            {suspend ? 'Why' : 'Note'}
            {suspend ? null : <span className="font-normal text-muted-foreground"> (optional)</span>}
          </Label>
          <Textarea
            id="status-reason"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              suspend ? 'For example, the subscription is unpaid since November' : 'For example, paid in full'
            }
          />
          {error ? <Notice tone="stop">{error}</Notice> : null}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button
            variant={suspend ? 'destructive' : 'default'}
            disabled={busy || (suspend && reason.trim().length < 3)}
            onClick={submit}
          >
            {busy ? <Spinner aria-hidden /> : null}
            {suspend ? `Suspend ${name}` : `Reactivate ${name}`}
          </Button>
          <ResponsiveDialogClose asChild>
            <Button variant="ghost">Not now</Button>
          </ResponsiveDialogClose>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
