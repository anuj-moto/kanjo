'use client';
import { forwardRef, useContext } from 'react';
import { OTPInputContext, REGEXP_ONLY_DIGITS } from 'input-otp';
import { InputOTP, InputOTPGroup } from '@/components/ui/input-otp';
import { cn } from 'cn';
import { PIN_LENGTH } from '@kanjo/core';

function Slot({ index, invalid }: { index: number; invalid?: boolean }) {
  const ctx = useContext(OTPInputContext);
  const { char, hasFakeCaret, isActive } = ctx.slots[index] ?? { char: null, hasFakeCaret: false, isActive: false };
  return (
    <div
      data-active={isActive || undefined}
      className={cn(
        'relative grid h-14 w-11 place-items-center rounded-lg border border-input bg-background transition-[border-color,box-shadow] duration-150 min-[380px]:w-12',
        isActive && 'z-10 border-ring ring-[3px] ring-ring/20',
        invalid && 'border-destructive',
        invalid && isActive && 'ring-destructive/20',
      )}
    >
      {char ? <span aria-hidden className="size-3 rounded-full bg-foreground" /> : null}
      {hasFakeCaret ? (
        <span aria-hidden className="pointer-events-none absolute h-6 w-px animate-caret-blink bg-foreground" />
      ) : null}
    </div>
  );
}

/**
 * Six boxes for a PIN, shown as dots. Digits only; the phone opens its number pad, and a password manager can fill it.
 * Controlled, so a wrong PIN can be cleared while everything else on the form stays.
 */
export const PinInput = forwardRef<
  HTMLInputElement,
  {
    id?: string;
    name: string;
    value: string;
    onChange: (v: string) => void;
    onComplete?: (v: string) => void;
    autoComplete: 'current-password' | 'new-password';
    invalid?: boolean;
    shake?: boolean;
    disabled?: boolean;
    autoFocus?: boolean;
    'aria-label'?: string;
    'aria-describedby'?: string;
  }
>(function PinInput({ invalid, shake, onChange, ...props }, ref) {
  return (
    <InputOTP
      ref={ref}
      maxLength={PIN_LENGTH}
      pattern={REGEXP_ONLY_DIGITS}
      inputMode="numeric"
      type="password"
      required
      onChange={(v: string) => onChange(v)}
      aria-invalid={invalid || undefined}
      pushPasswordManagerStrategy="none"
      containerClassName={cn(shake && 'animate-shake')}
      {...props}
    >
      <InputOTPGroup>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <Slot key={i} index={i} invalid={invalid} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
});
