'use client';
import { useActionState, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ArrowRight,
  Calculator,
  CircleCheck,
  ClipboardCheck,
  KeyRound,
  LogIn,
  Pencil,
  Store,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { setOwnPin, signIn } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { PhoneField } from '@/components/kanjo/phone-field';
import { Notice } from '@/components/kanjo/notice';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { ACCOUNT_LABEL, ACCOUNT_TYPES, isAccountType, type AccountType } from '@/lib/account-types';
import { OWNERS_SUPPORT } from '@/lib/brand';
import { DEFAULT_COUNTRY, countryOf, normalizePhone, phoneProblem, prettyPhone } from '@kanjo/core';
import { PinInput } from './pin-input';

/** Where the restaurant sign-in remembers the last number and account type on this device. */
const REMEMBER = 'kanjo-last-phone';
const remembered = (key: string): { phone: string; country: string; type?: string } | null => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v && typeof v.phone === 'string' ? v : null;
  } catch {
    return null;
  }
};
const TYPE_ICON: Record<AccountType, LucideIcon> = {
  owner: Store,
  gm: ClipboardCheck,
  accountant: Calculator,
  staff: UserRound,
};
const useMounted = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
/** A number that can sign in: readable, and for India a mobile of exactly ten digits starting 6 to 9 (core phoneProblem). */
const signInPhone = (phone: string, country: string) => {
  const e164 = normalizePhone(phone, countryOf(country).dial);
  return !!e164 && phoneProblem(e164, 'mobile') === null;
};

/**
 * Account type and phone number, then PIN. Both steps stay on this device until the PIN is complete, so the page never
 * says whether a number has an account; the type is checked on the server only after the PIN is right. The type and
 * number are remembered here for next time; "Change" goes back to pick again. With `accountTypes={null}` there is no
 * type to pick (the platform's sign-in): the number, then the PIN.
 */
export function SignInForm({
  action = signIn,
  accountTypes = ACCOUNT_TYPES,
  help = `Forgot your PIN? Ask the owner to reset it. ${OWNERS_SUPPORT}`,
  rememberKey = REMEMBER,
}: {
  /** The server action the form posts to (phone, country, type when picked, pin). It redirects once the PIN is right. */
  action?: typeof signIn;
  /** The account types to pick from; null hides the picker. */
  accountTypes?: readonly AccountType[] | null;
  /** The line under the form: who to ask about a forgotten PIN. */
  help?: ReactNode;
  /** Where this device remembers the last number. */
  rememberKey?: string;
}) {
  const [state, formAction, busy] = useActionState(action, null);
  const mounted = useMounted();
  const types = accountTypes ?? [];
  const picker = types.length > 0;
  const [phone, setPhone] = useState(''); // kept after a wrong PIN; only the PIN is cleared
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const [type, setType] = useState<AccountType | ''>('');
  const [step, setStep] = useState<'phone' | 'pin'>('phone');
  const [pin, setPin] = useState('');
  const [shake, setShake] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  // A number (and its type, when there is a picker) from last time goes straight to the PIN; a number alone still asks
  // for the type. Read once, when the form first shows.
  useEffect(() => {
    const r = remembered(rememberKey);
    if (!r) return;
    setPhone(r.phone);
    setCountry(r.country || DEFAULT_COUNTRY);
    if (!picker) setStep('pin');
    else if (isAccountType(r.type) && types.includes(r.type)) {
      setType(r.type);
      setStep('pin');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, when the form first shows
  }, []);
  // A wrong PIN: clear the boxes, shake them, and put the cursor back.
  useEffect(() => {
    if (state && !state.ok) {
      setPin('');
      setShake((n) => n + 1);
      pinRef.current?.focus();
    }
  }, [state]);

  const valid = signInPhone(phone, country) && (!picker || !!type);
  const toPin = () => {
    if (valid) {
      setStep('pin');
      setTimeout(() => pinRef.current?.focus(), 30);
    }
  };
  const change = () => {
    try {
      localStorage.removeItem(rememberKey);
    } catch {
      /* private mode */
    }
    setPin('');
    setStep('phone');
  };
  const submit = () => {
    if (busy || pin.length < 6) return;
    try {
      localStorage.setItem(rememberKey, JSON.stringify(picker ? { phone, country, type } : { phone, country }));
    } catch {
      /* private mode */
    }
    form.current?.requestSubmit();
  };

  return (
    <form
      ref={form}
      action={formAction}
      onSubmit={(e) => {
        if (step === 'phone') {
          e.preventDefault();
          toPin();
        }
      }}
      className="space-y-6"
    >
      <input type="hidden" name="phone" value={phone} />
      <input type="hidden" name="country" value={country} />
      {picker ? <input type="hidden" name="type" value={type} /> : null}
      {step === 'phone' || !mounted ? (
        <div className="space-y-6">
          {picker ? (
            <div>
              <p id="account-type" className="mb-2 text-sm font-semibold">
                I’m signing in as
              </p>
              <Choice
                aria-labelledby="account-type"
                value={type}
                onValueChange={(v) => setType(v as AccountType)}
                className="grid grid-cols-2 gap-2"
              >
                {types.map((t) => {
                  const Icon = TYPE_ICON[t];
                  return (
                    <ChoiceItem key={t} value={t} className="justify-start gap-2.5 px-3.5">
                      <Icon aria-hidden className="size-4 shrink-0" />
                      {ACCOUNT_LABEL[t]}
                      <CircleCheck
                        aria-hidden
                        className="ml-auto hidden size-[1.125rem] shrink-0 group-data-[state=on]/choice:block"
                      />
                    </ChoiceItem>
                  );
                })}
              </Choice>
            </div>
          ) : null}
          <div>
            <Label htmlFor="phone" className="font-semibold">
              Phone number
            </Label>
            <PhoneField
              id="phone"
              required
              large
              country={country}
              onCountry={setCountry}
              value={phone}
              onValue={setPhone}
            />
          </div>
          <Button size="lg" className="w-full" disabled={!valid}>
            Continue
            <ArrowRight aria-hidden />
          </Button>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3">
            <span className="min-w-0">
              <span className="block text-sm text-muted-foreground">
                {picker && type ? (
                  <>
                    Signing in as <span className="font-semibold text-foreground">{ACCOUNT_LABEL[type]}</span>
                  </>
                ) : (
                  'Signing in with'
                )}
              </span>
              <span className="block truncate font-semibold figures">
                {prettyPhone(phone, countryOf(country).dial)}
              </span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={change}
              aria-label={picker ? 'Change the account type or number' : 'Change the number'}
            >
              <Pencil aria-hidden />
              Change
            </Button>
          </div>
          <div>
            <Label htmlFor="pin" className="mb-2 font-semibold">
              PIN
            </Label>
            <PinInput
              key={shake}
              ref={pinRef}
              id="pin"
              name="pin"
              autoComplete="current-password"
              autoFocus
              aria-label="PIN, 6 digits"
              value={pin}
              onChange={setPin}
              onComplete={submit}
              invalid={!!state && !state.ok && pin.length === 0}
              shake={shake > 0}
              disabled={busy}
            />
          </div>
          {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
          <Button
            size="lg"
            className="w-full"
            disabled={busy || pin.length < 6}
            onClick={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {busy ? <Spinner aria-hidden /> : <LogIn aria-hidden />}Sign in
          </Button>
        </div>
      )}
      <p className="text-center text-sm text-muted-foreground">{help}</p>
    </form>
  );
}

/** A new PIN of their own: after a temporary one, or a change from the account page (which asks for the current PIN). */
export function ChoosePinForm({ askOld }: { askOld: boolean }) {
  const [state, action, busy] = useActionState(setOwnPin, null);
  const [old, setOld] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state?.ok) {
      setOld('');
      setPin('');
      setConfirm('');
    } else if (state) {
      setConfirm('');
    }
  }, [state]);
  const mismatch = confirm.length === 6 && pin.length === 6 && confirm !== pin;
  return (
    <form action={action} className="space-y-5">
      {askOld ? (
        <div>
          <Label htmlFor="old" className="mb-2 font-semibold">
            Current PIN
          </Label>
          <PinInput
            id="old"
            name="old"
            autoComplete="current-password"
            value={old}
            onChange={setOld}
            onComplete={() => newRef.current?.focus()}
            aria-label="Current PIN"
          />
        </div>
      ) : null}
      <div>
        <Label htmlFor="new-pin" className="mb-2 font-semibold">
          New PIN (6 digits)
        </Label>
        <PinInput
          ref={newRef}
          id="new-pin"
          name="pin"
          autoComplete="new-password"
          autoFocus={!askOld}
          value={pin}
          onChange={setPin}
          onComplete={() => confirmRef.current?.focus()}
          aria-label="New PIN, 6 digits"
        />
      </div>
      <div>
        <Label htmlFor="confirm" className="mb-2 font-semibold">
          The same PIN again
        </Label>
        <PinInput
          ref={confirmRef}
          id="confirm"
          name="confirm"
          autoComplete="new-password"
          value={confirm}
          onChange={setConfirm}
          invalid={mismatch}
          aria-label="The same PIN again"
        />
        {mismatch ? <p className="mt-2 text-sm text-destructive">The two PINs aren&rsquo;t the same.</p> : null}
      </div>
      {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
      {state?.ok ? <Notice tone="ok">Your PIN is changed.</Notice> : null}
      <Button size="lg" className="w-full" disabled={busy}>
        {busy ? <Spinner aria-hidden /> : <KeyRound aria-hidden />}
        {askOld ? 'Change my PIN' : 'Save my PIN'}
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        Not one digit repeated, not a run like 123456. Keep it to yourself.
      </p>
    </form>
  );
}
