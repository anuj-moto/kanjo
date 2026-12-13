'use client';
import { useMemo } from 'react';
import { cn } from 'cn';
import { COUNTRIES, countryOf } from '@kanjo/core';
import { Input } from '@/components/ui/input';
import { Combobox } from './combobox';

/**
 * A phone number with its country code. The code shows as "IN +91"; tapping it opens a searchable list of countries
 * (by name or code). India is first, and an unknown code shows as India. With `countryName`, the chosen country posts
 * with the form.
 */
export function PhoneField({
  id,
  country,
  onCountry,
  value,
  onValue,
  name,
  countryName,
  required,
  placeholder = '98765 43210',
  className,
  large,
}: {
  id: string;
  country: string;
  onCountry: (iso: string) => void;
  value: string;
  onValue: (v: string) => void;
  name?: string;
  countryName?: string;
  required?: boolean;
  placeholder?: string;
  className?: string;
  large?: boolean;
}) {
  const c = countryOf(country);
  const options = useMemo(
    () =>
      COUNTRIES.map((x) => ({
        value: x.iso,
        label: x.name,
        hint: `+${x.dial}`,
        keywords: [x.dial, `+${x.dial}`, x.iso],
      })),
    [],
  );
  return (
    <div className={cn('mt-2 flex gap-2', className)}>
      <Combobox
        aria-label="Country code"
        name={countryName}
        value={c.iso}
        onValueChange={onCountry}
        options={options}
        title="Country code"
        searchPlaceholder="Country or code"
        emptyText="No country by that name or code."
        className={cn('w-auto shrink-0 gap-1.5 px-3', large && 'h-12')}
        contentClassName="w-80"
        triggerLabel={() => (
          <span className="flex items-center gap-1.5 font-medium">
            <span className="text-xs text-muted-foreground">{c.iso}</span>
            <span className={cn('figures', large && 'text-lg')}>+{c.dial}</span>
          </span>
        )}
      />
      <Input
        id={id}
        name={name}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        required={required}
        placeholder={placeholder}
        className={cn('min-w-0 flex-1 figures', large ? 'h-12 text-lg' : 'h-11')}
        value={value}
        onChange={(e) => onValue(e.target.value)}
      />
    </div>
  );
}
