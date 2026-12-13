'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Dices, KeyRound, LogOut, Plus, Power, PowerOff, Save } from 'lucide-react';
import { DEFAULT_COUNTRY, makePin, splitPhone } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { dutiesAt, STAFF_DUTIES_NOTE, withStaffDuties } from '@/lib/duties';
import { PhoneField } from '@/components/kanjo/phone-field';
import { toast } from 'sonner';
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
import type { ActResult } from '@/server/people';
import type { SalesSource } from '@/server/session';
import {
  changeDuties,
  editAccount,
  endAccess,
  giveAccess,
  newPerson,
  restoreAccess,
  setPinFor,
  signOutAll,
} from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ConfirmButton } from '@/components/kanjo/confirm-button';

const area = 'mt-2';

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
        toast.success(success);
        after?.();
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, run };
}

/** A new person at the outlet on screen, which is `salesSource`'s kind: the floor's duties are offered only where it runs tables. */
export function AddPerson({ salesSource }: { salesSource: SalesSource }) {
  const { busy, problem, run } = useAct();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('staff');
  const [duties, setDuties] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const pill =
    'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setName('');
          setEmail('');
          setPhone('');
          setCountry(DEFAULT_COUNTRY);
          setRole('staff');
          setDuties([]);
          setOpen(true);
        }}
      >
        <Plus aria-hidden />
        Add
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Add a person</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                They can sign in from today and see only what their role allows.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-4 px-5">
              <div>
                <Label htmlFor="p-name" className="font-semibold">
                  Name
                </Label>
                <Input
                  id="p-name"
                  className="mt-2"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Priya Sharma"
                />
              </div>
              <div>
                <Label htmlFor="p-phone" className="font-semibold">
                  Phone number
                </Label>
                <PhoneField id="p-phone" country={country} onCountry={setCountry} value={phone} onValue={setPhone} />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  They sign in with this number and a PIN you set on their account.
                </p>
              </div>
              <div>
                <Label htmlFor="p-email" className="font-semibold">
                  Email (optional)
                </Label>
                <Input
                  id="p-email"
                  type="email"
                  autoComplete="off"
                  className="mt-2"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="priya@example.com"
                />
              </div>
              <fieldset>
                <legend className="mb-2 font-semibold">Role</legend>
                <ToggleGroup
                  type="single"
                  spacing={2}
                  value={role}
                  onValueChange={(r) => {
                    if (r) setRole(r);
                  }}
                  className="flex w-full"
                >
                  <ToggleGroupItem value="staff" className={pill}>
                    Staff
                  </ToggleGroupItem>
                  <ToggleGroupItem value="gm" className={pill}>
                    GM
                  </ToggleGroupItem>
                  <ToggleGroupItem value="accountant" className={pill}>
                    Accountant
                  </ToggleGroupItem>
                </ToggleGroup>
              </fieldset>
              {role === 'staff' ? <p className="text-sm text-muted-foreground">{STAFF_DUTIES_NOTE}</p> : null}
              {role === 'staff'
                ? dutiesAt(salesSource).map((d) => (
                    <label
                      key={d.key}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3"
                    >
                      <span>{d.label}</span>
                      <Switch
                        checked={duties.includes(d.key)}
                        onCheckedChange={(on) => setDuties(on ? [...duties, d.key] : duties.filter((x) => x !== d.key))}
                      />
                    </label>
                  ))
                : null}
              {problem ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={busy || name.trim().length < 2}
                onClick={() =>
                  run(
                    () => newPerson(name, role, role === 'staff' ? withStaffDuties(duties) : [], email, phone, country),
                    `${name} added`,
                    () => setOpen(false),
                  )
                }
              >
                {busy ? <Spinner aria-hidden /> : null}Add {name.trim() || 'the person'}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

/**
 * A staff member's duties at the outlet on screen (of kind `salesSource`). Only the duties the outlet offers show; one it
 * doesn't offer that they still hold is kept as it is when another is switched.
 */
export function DutySwitches({
  person,
  duties,
  salesSource,
}: {
  person: string;
  duties: string[];
  salesSource: SalesSource;
}) {
  const { busy, problem, run } = useAct();
  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-sm text-muted-foreground">{STAFF_DUTIES_NOTE}</p>
      {dutiesAt(salesSource).map((d) => (
        <label
          key={d.key}
          className="flex cursor-pointer items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2 text-sm"
        >
          <span>{d.label}</span>
          <Switch
            disabled={busy}
            checked={duties.includes(d.key)}
            onCheckedChange={(on) =>
              run(
                () => changeDuties(person, on ? [...duties, d.key] : duties.filter((x) => x !== d.key)),
                'Duties changed',
              )
            }
          />
        </label>
      ))}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** Switching someone off takes effect at once: their next tap finds the door closed. Switching back on needs a reason too. */
export function AccessButton({ person, name, on }: { person: string; name: string; on: boolean }) {
  const { busy, problem, run } = useAct();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className={on ? 'text-destructive hover:bg-danger-soft' : undefined}
        onClick={() => {
          setReason('');
          setOpen(true);
        }}
      >
        {on ? (
          <>
            <PowerOff aria-hidden />
            Switch off
          </>
        ) : (
          <>
            <Power aria-hidden />
            Switch on
          </>
        )}
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{on ? `Switch ${name} off` : `Switch ${name} back on`}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                {on
                  ? 'Their access ends this minute, on every device. Everything they entered stays in the books under their name.'
                  : 'They can sign in again with the role they had.'}
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="access-reason" className="font-semibold">
                Why (for the record)
              </Label>
              <Textarea
                id="access-reason"
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className={area}
                placeholder={on ? 'For example: left on 28 October' : 'For example: back from leave'}
              />
              {problem ? (
                <p role="alert" className="mt-2 text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                variant={on ? 'destructive' : 'default'}
                disabled={busy || reason.trim().length < 3}
                onClick={() =>
                  run(
                    () => (on ? endAccess(person, reason) : restoreAccess(person, reason)),
                    on ? `${name} is switched off` : `${name} is back on`,
                    () => setOpen(false),
                  )
                }
              >
                {busy ? <Spinner aria-hidden /> : null}
                {on ? 'Switch off now' : 'Switch on'}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

export function EditAccount({
  person,
  name: n,
  email: e,
  phone: p,
}: {
  person: string;
  name: string;
  email: string;
  phone: string;
}) {
  const { busy, problem, run } = useAct();
  const start = splitPhone(p);
  const [name, setName] = useState(n);
  const [email, setEmail] = useState(e);
  const [phone, setPhone] = useState(start.national);
  const [country, setCountry] = useState(start.iso);
  const changed = name !== n || email !== e || phone !== start.national || country !== start.iso;
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <div>
        <Label htmlFor="a-name" className="font-semibold">
          Name
        </Label>
        <Input id="a-name" className="mt-2" value={name} onChange={(x) => setName(x.target.value)} />
      </div>
      <div>
        <Label htmlFor="a-phone" className="font-semibold">
          Phone number (signs in with it)
        </Label>
        <PhoneField id="a-phone" country={country} onCountry={setCountry} value={phone} onValue={setPhone} />
      </div>
      <div>
        <Label htmlFor="a-email" className="font-semibold">
          Email (optional)
        </Label>
        <Input
          id="a-email"
          type="email"
          autoComplete="off"
          className="mt-2"
          value={email}
          onChange={(x) => setEmail(x.target.value)}
        />
      </div>
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Button
        className="w-full"
        disabled={busy || !changed || name.trim().length < 2}
        onClick={() => run(() => editAccount(person, name, email, phone, country), 'Saved')}
      >
        {busy ? <Spinner aria-hidden /> : <Save aria-hidden />}Save the details
      </Button>
    </div>
  );
}

/**
 * A role at an outlet the owner owns: change the role here (the old one ends now), or add a place at another outlet.
 * The duties offered are the chosen outlet's: the floor's only where it runs tables (`salesSource`, passed by the page).
 * An outlet given without its kind offers no floor duty, and saving there keeps any floor duty the person already holds.
 */
export function AccessForm({
  person,
  outlets,
  current,
}: {
  person: string;
  outlets: { id: string; name: string; salesSource?: SalesSource }[];
  current: { outletId: string; role: string; duties: string[] } | null;
}) {
  const { busy, problem, run } = useAct();
  const [outletId, setOutletId] = useState(current?.outletId ?? outlets[0]?.id ?? '');
  const [role, setRole] = useState(current?.role ?? 'staff');
  const [duties, setDuties] = useState<string[]>(current?.duties ?? []);
  const offered = dutiesAt(outlets.find((o) => o.id === outletId)?.salesSource);
  // Saved: what the chosen outlet offers, plus anything it doesn't that they already hold there, so a duty this form
  // can't show is never dropped by saving another, nor carried to an outlet that doesn't offer it.
  const held = current?.outletId === outletId ? current.duties : [];
  const saved = duties.filter((k) => offered.some((d) => d.key === k) || held.includes(k));
  const pill =
    'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      {outlets.length > 1 ? (
        <Select value={outletId} onValueChange={setOutletId}>
          <SelectTrigger aria-label="Outlet" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {outlets.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <ToggleGroup
        type="single"
        spacing={2}
        value={role}
        onValueChange={(r) => {
          if (r) setRole(r);
        }}
        className="flex w-full"
      >
        <ToggleGroupItem value="staff" className={pill}>
          Staff
        </ToggleGroupItem>
        <ToggleGroupItem value="gm" className={pill}>
          GM
        </ToggleGroupItem>
        <ToggleGroupItem value="accountant" className={pill}>
          Accountant
        </ToggleGroupItem>
      </ToggleGroup>
      {role === 'staff' ? <p className="text-sm text-muted-foreground">{STAFF_DUTIES_NOTE}</p> : null}
      {role === 'staff'
        ? offered.map((d) => (
            <label
              key={d.key}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2 text-sm"
            >
              <span>{d.label}</span>
              <Switch
                checked={duties.includes(d.key)}
                onCheckedChange={(on) => setDuties(on ? [...duties, d.key] : duties.filter((x) => x !== d.key))}
              />
            </label>
          ))
        : null}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Button
        className="w-full"
        disabled={busy || !outletId}
        onClick={() =>
          run(
            () => giveAccess(person, outletId, role, role === 'staff' ? withStaffDuties(saved) : [], true),
            'Access saved',
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : null}Save the role at{' '}
        {outlets.find((o) => o.id === outletId)?.name ?? 'this outlet'}
      </Button>
    </div>
  );
}

export function SignOutAll({ person, name }: { person: string; name: string }) {
  const { busy, problem, run } = useAct();
  return (
    <div>
      <ConfirmButton
        variant="outline"
        className="w-full"
        disabled={busy}
        onConfirm={() => run(() => signOutAll(person), `${name} is signed out on every device`)}
        title={`Sign ${name} out everywhere?`}
        confirm="Sign out everywhere"
        destructive
        description={`${name} is signed out on every phone and computer at once, and signs in again with their PIN.`}
      >
        {busy ? <Spinner aria-hidden /> : <LogOut aria-hidden />}Sign {name} out on every device
      </ConfirmButton>
      {problem ? (
        <p role="alert" className="mt-2 text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The owner gives someone a temporary PIN to sign in with. It works once: at sign-in they must pick their own. Setting one
 * also signs them out everywhere and lifts a lock.
 */
export function SetPinForm({ person, name, hasPhone }: { person: string; name: string; hasPhone: boolean }) {
  const { busy, problem, run } = useAct();
  const [pin, setPin] = useState('');
  const [given, setGiven] = useState<string | null>(null);
  const random = () => setPin(makePin((n) => crypto.getRandomValues(new Uint32Array(1))[0]! % n));
  if (!hasPhone)
    return (
      <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Add {name}’s phone number above first: it is how they sign in.
      </p>
    );
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5">
      <Label htmlFor="temp-pin" className="font-semibold">
        Temporary PIN for {name}
      </Label>
      <div className="flex gap-2">
        <Input
          id="temp-pin"
          inputMode="numeric"
          maxLength={6}
          autoComplete="off"
          className="h-12 text-center text-xl tracking-[0.4em] figures"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder="000000"
        />
        <Button type="button" variant="outline" className="h-12" onClick={random}>
          <Dices aria-hidden />
          Make one
        </Button>
      </div>
      {given ? (
        <p className="rounded-xl bg-success-soft px-4 py-3 text-sm text-success">
          Give {name} the PIN <span className="font-semibold figures">{given}</span> in person. It works once; they pick
          their own at sign-in.
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
      <Button
        className="w-full"
        disabled={busy || pin.length !== 6}
        onClick={() =>
          run(
            () => setPinFor(person, pin),
            'Temporary PIN set',
            () => {
              setGiven(pin);
              setPin('');
            },
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : <KeyRound aria-hidden />}Set the temporary PIN
      </Button>
      <p className="text-xs text-muted-foreground">
        Setting a PIN signs {name} out on every device and lifts a lock after wrong PINs.
      </p>
    </div>
  );
}
