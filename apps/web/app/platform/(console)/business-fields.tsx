'use client';
import { useId, useState, type ChangeEvent } from 'react';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { MoneyInput } from '@/components/kanjo/money-input';

/** A business's settings as the form holds them: text as typed, the GST rate as basis points ("500"). */
export interface BusinessValues {
  name: string;
  legalName: string;
  gstin: string;
  state: string;
  gstRate: string;
  address?: string;
  serviceCharge?: string;
  discountLimit?: string;
}
export interface RateOption {
  value: string;
  label: string;
  note: string;
}

const Optional = () => <span className="font-normal text-muted-foreground"> (optional)</span>;

/** What the settings page says on the service charge and discount limit fields while one is blank. */
export interface RequiredNumbers {
  serviceCharge: string;
  discountLimit: string;
}

/**
 * A business's settings as form fields. Every value is held here and posts under its own name, so a refused save keeps
 * what was typed. `full` adds the address, service charge and discount limit (the settings page; a new business starts
 * on the defaults). There the two numbers are required: a blank one says so on the field, and the server refuses it.
 */
export function BusinessFields({
  initial,
  states,
  rates,
  sampleGstin,
  full = false,
  requiredNumbers,
}: {
  initial: BusinessValues;
  states: readonly string[];
  rates: readonly RateOption[];
  sampleGstin: string;
  full?: boolean;
  requiredNumbers?: RequiredNumbers;
}) {
  const id = useId();
  const [v, set] = useState(initial);
  const text = (k: keyof BusinessValues) => ({
    name: k,
    value: v[k] ?? '',
    onChange: (e: ChangeEvent<HTMLInputElement>) => set((was) => ({ ...was, [k]: e.target.value })),
  });
  const blankCharge = !!requiredNumbers && !(v.serviceCharge ?? '').trim();
  const blankLimit = !!requiredNumbers && !(v.discountLimit ?? '').trim();
  const note = (blank: boolean) =>
    blank ? 'mt-1.5 text-sm font-medium text-destructive' : 'mt-1.5 text-sm text-muted-foreground';

  return (
    <div className="space-y-5">
      <div>
        <Label htmlFor={`${id}-name`} className="font-semibold">
          Business name
        </Label>
        <Input
          id={`${id}-name`}
          required
          maxLength={80}
          autoComplete="off"
          placeholder="For example, Spice Route"
          className="mt-2"
          {...text('name')}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">The name the team sees in the app.</p>
      </div>
      <div>
        <Label htmlFor={`${id}-legal`} className="font-semibold">
          Legal name
          <Optional />
        </Label>
        <Input
          id={`${id}-legal`}
          maxLength={120}
          autoComplete="off"
          placeholder="For example, Spice Route Hospitality Pvt Ltd"
          className="mt-2"
          {...text('legalName')}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">As registered, when it isn’t the name above.</p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${id}-state`} className="font-semibold">
            State
          </Label>
          <Select name="state" value={v.state} onValueChange={(state) => set((was) => ({ ...was, state }))}>
            <SelectTrigger id={`${id}-state`} className="mt-2 w-full">
              <SelectValue placeholder="Pick the state" />
            </SelectTrigger>
            <SelectContent>
              {states.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor={`${id}-gstin`} className="font-semibold">
            GSTIN
            <Optional />
          </Label>
          <Input
            id={`${id}-gstin`}
            maxLength={15}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder={sampleGstin}
            className="mt-2 uppercase figures placeholder:normal-case"
            {...text('gstin')}
          />
        </div>
      </div>
      <div>
        <p id={`${id}-rate`} className="mb-2 text-sm font-semibold">
          GST on food and drink
        </p>
        <input type="hidden" name="gstRate" value={v.gstRate} />
        <Choice
          aria-labelledby={`${id}-rate`}
          value={v.gstRate}
          onValueChange={(gstRate) => set((was) => ({ ...was, gstRate }))}
          className="grid grid-cols-2 gap-2"
        >
          {rates.map((r) => (
            <ChoiceItem
              key={r.value}
              value={r.value}
              className="h-auto flex-col items-start gap-0.5 px-3.5 py-2.5 text-left whitespace-normal"
            >
              <span className="text-base figures">{r.label}</span>
              <span className="text-xs font-normal opacity-80">{r.note}</span>
            </ChoiceItem>
          ))}
        </Choice>
      </div>
      {full ? (
        <>
          <div>
            <Label htmlFor={`${id}-address`} className="font-semibold">
              Registered address
              <Optional />
            </Label>
            <Input
              id={`${id}-address`}
              maxLength={200}
              autoComplete="off"
              placeholder="For example, 14 Hill Road, Bandra West, Mumbai 400050"
              className="mt-2"
              {...text('address')}
            />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${id}-service`} className="font-semibold">
                Service charge
              </Label>
              <InputGroup className="mt-2">
                <InputGroupInput
                  id={`${id}-service`}
                  required
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={5}
                  className="figures"
                  aria-invalid={blankCharge || undefined}
                  aria-describedby={`${id}-service-note`}
                  {...text('serviceCharge')}
                />
                <InputGroupAddon align="inline-end">%</InputGroupAddon>
              </InputGroup>
              <p id={`${id}-service-note`} className={note(blankCharge)}>
                {blankCharge && requiredNumbers ? requiredNumbers.serviceCharge : '0 for none, up to 20.'}
              </p>
            </div>
            <div>
              <Label htmlFor={`${id}-discount`} className="font-semibold">
                Discount limit
              </Label>
              <MoneyInput
                id={`${id}-discount`}
                required
                className="mt-2"
                maxLength={12}
                aria-invalid={blankLimit || undefined}
                aria-describedby={`${id}-discount-note`}
                {...text('discountLimit')}
              />
              <p id={`${id}-discount-note`} className={note(blankLimit)}>
                {blankLimit && requiredNumbers
                  ? requiredNumbers.discountLimit
                  : 'A bigger discount on a bill needs the owner.'}
              </p>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
