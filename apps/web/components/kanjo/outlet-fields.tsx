'use client';
import { useId, useState } from 'react';
import { DEFAULT_COUNTRY, splitPhone } from '@kanjo/core';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { KIND_LABEL, OUTLET_KINDS } from '@/lib/outlets';
import { Choice, ChoiceItem } from './choice';
import { Disclosure } from './disclosure';
import { PhoneField } from './phone-field';

export interface OutletValues {
  kind: string;
  address: string;
  city: string;
  phone: string | null;
  email: string;
  hours: string;
  seats: string;
  taxId: string;
  posTag: string;
}
export const blankOutlet: OutletValues = {
  kind: '',
  address: '',
  city: '',
  phone: null,
  email: '',
  hours: '',
  seats: '',
  taxId: '',
  posTag: '',
};

/**
 * An outlet's details as form fields: what kind of place and where it is up front, the rest under "More details". Every
 * value travels in a hidden field, so folding "More details" away never drops what's in it; a blank clears a detail.
 */
export function OutletFields({ initial, moreOpen = false }: { initial: OutletValues; moreOpen?: boolean }) {
  const id = useId(); // two forms can be on screen at once (the details, and Add an outlet over them)
  const phone = splitPhone(initial.phone);
  const [v, set] = useState({ ...initial, phone: phone.national, country: phone.iso || DEFAULT_COUNTRY });
  const field = (k: keyof typeof v) => ({
    value: v[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ ...v, [k]: e.target.value }),
  });
  const more = (
    <div className="space-y-4 pt-3">
      <div>
        <Label htmlFor={`${id}-phone`} className="font-semibold">
          Phone
        </Label>
        <PhoneField
          id={`${id}-phone`}
          country={v.country}
          onCountry={(c) => set({ ...v, country: c })}
          value={v.phone}
          onValue={(p) => set({ ...v, phone: p })}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-email`} className="font-semibold">
          Email
        </Label>
        <Input
          id={`${id}-email`}
          type="email"
          inputMode="email"
          autoComplete="off"
          placeholder="For example, bandra@yourrestaurant.in"
          className="mt-2"
          {...field('email')}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-hours`} className="font-semibold">
          Opening hours
        </Label>
        <Input
          id={`${id}-hours`}
          maxLength={120}
          placeholder="For example, every day, 11:00 to 23:00"
          className="mt-2"
          {...field('hours')}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-pos`} className="font-semibold">
          Name or code on the POS report
        </Label>
        <Input
          id={`${id}-pos`}
          maxLength={60}
          autoComplete="off"
          placeholder="As printed, for example SAFFRON BANDRA"
          className="mt-2"
          {...field('posTag')}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">
          An emailed day-end report that carries it lands at this outlet.
        </p>
      </div>
      <div>
        <Label htmlFor={`${id}-tax`} className="font-semibold">
          FSSAI licence no.
        </Label>
        <Input
          id={`${id}-tax`}
          inputMode="numeric"
          maxLength={17}
          autoComplete="off"
          aria-describedby={`${id}-tax-hint`}
          className="mt-2"
          {...field('taxId')}
        />
        <p id={`${id}-tax-hint`} className="mt-1.5 text-sm text-muted-foreground">
          The 14-digit number on your FSSAI licence, or leave it empty.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`${id}-seats`} className="font-semibold">
            Seats
          </Label>
          <Input
            id={`${id}-seats`}
            inputMode="numeric"
            maxLength={4}
            placeholder="80"
            className="mt-2"
            {...field('seats')}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {(['kind', 'address', 'city', 'phone', 'email', 'hours', 'seats', 'taxId', 'posTag'] as const).map((k) => (
        <input key={k} type="hidden" name={k} value={v[k]} />
      ))}
      <input type="hidden" name="phoneCountry" value={v.country} />
      <div>
        <p id={`${id}-kind`} className="mb-2 text-sm font-semibold">
          What kind of place
        </p>
        <Choice
          aria-labelledby={`${id}-kind`}
          value={v.kind}
          onValueChange={(k) => set({ ...v, kind: k })}
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {OUTLET_KINDS.map((k) => (
            <ChoiceItem key={k} value={k}>
              {KIND_LABEL[k]}
            </ChoiceItem>
          ))}
        </Choice>
      </div>
      <div>
        <Label htmlFor={`${id}-address`} className="font-semibold">
          Address
        </Label>
        <Input
          id={`${id}-address`}
          maxLength={200}
          autoComplete="street-address"
          placeholder="Street and number"
          className="mt-2"
          {...field('address')}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-city`} className="font-semibold">
          Area and city
        </Label>
        <Input
          id={`${id}-city`}
          maxLength={100}
          placeholder="For example, Bandra, Mumbai"
          className="mt-2"
          {...field('city')}
        />
      </div>
      {moreOpen ? (
        more
      ) : (
        <Disclosure label="More details: phone, email, hours, POS report name, FSSAI licence, seats">{more}</Disclosure>
      )}
    </div>
  );
}
