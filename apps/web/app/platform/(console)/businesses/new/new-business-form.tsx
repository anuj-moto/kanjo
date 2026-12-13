'use client';
import { useActionState, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Building2 } from 'lucide-react';
import { DEFAULT_COUNTRY } from '@kanjo/core';
import { createBusinessAction } from '@/app/platform/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Notice } from '@/components/kanjo/notice';
import { PhoneField } from '@/components/kanjo/phone-field';
import { Section } from '@/components/kanjo/primitives';
import { BusinessFields, type RateOption } from '../../business-fields';
import { TemporaryPin } from '../../temporary-pin';

/**
 * Sets up a business in one go: its settings, its first outlet and its owner. Once it is created, the form gives way to
 * the owner's temporary PIN, shown this once.
 */
export function NewBusinessForm({
  states,
  rates,
  sampleGstin,
}: {
  states: readonly string[];
  rates: readonly RateOption[];
  sampleGstin: string;
}) {
  const [state, action, busy] = useActionState(createBusinessAction, null);
  const [outlet, setOutlet] = useState('');
  const [owner, setOwner] = useState({ name: '', phone: '', country: DEFAULT_COUNTRY });

  if (state?.ok) {
    return (
      <div className="space-y-6">
        <Notice tone="ok" title={`${state.businessName} is set up`}>
          Its first outlet is ready, with {state.ownerName} as the owner.
        </Notice>
        <TemporaryPin pin={state.pin} owner={state.ownerName} phone={state.ownerPhone} />
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button asChild size="lg">
            <Link href={`/platform/businesses/${state.businessId}`}>
              Open {state.businessName}
              <ArrowRight aria-hidden />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/platform">Back to businesses</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form action={action}>
      <Section title="The business">
        <BusinessFields
          initial={{ name: '', legalName: '', gstin: '', state: '', gstRate: '500' }}
          states={states}
          rates={rates}
          sampleGstin={sampleGstin}
        />
      </Section>

      <Section title="Its first outlet" description="More outlets can be added from the business’s page.">
        <Label htmlFor="outlet-name" className="font-semibold">
          Outlet name
        </Label>
        <Input
          id="outlet-name"
          name="outletName"
          required
          maxLength={60}
          autoComplete="off"
          placeholder="For example, Spice Route Bandra"
          className="mt-2"
          value={outlet}
          onChange={(e) => setOutlet(e.target.value)}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">
          Its sales come in from its own POS, through the day-end report.
        </p>
      </Section>

      <Section title="The owner" description="They sign in with their phone number and add their team.">
        <div className="space-y-5">
          <div>
            <Label htmlFor="owner-name" className="font-semibold">
              Owner’s name
            </Label>
            <Input
              id="owner-name"
              name="ownerName"
              required
              maxLength={80}
              autoComplete="off"
              placeholder="For example, Priya Sharma"
              className="mt-2"
              value={owner.name}
              onChange={(e) => setOwner({ ...owner, name: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="owner-phone" className="font-semibold">
              Owner’s phone number
            </Label>
            <input type="hidden" name="ownerPhone" value={owner.phone} />
            <input type="hidden" name="ownerCountry" value={owner.country} />
            <PhoneField
              id="owner-phone"
              required
              country={owner.country}
              onCountry={(country) => setOwner({ ...owner, country })}
              value={owner.phone}
              onValue={(phone) => setOwner({ ...owner, phone })}
            />
            <p className="mt-1.5 text-sm text-muted-foreground">
              Their temporary PIN appears on the next screen, once.
            </p>
          </div>
        </div>
      </Section>

      <div className="mt-10 space-y-4">
        {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy}>
          {busy ? <Spinner aria-hidden /> : <Building2 aria-hidden />}Set up the business
        </Button>
      </div>
    </form>
  );
}
