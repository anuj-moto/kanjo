import { notFound } from 'next/navigation';
import { History, UserRound } from 'lucide-react';
import { formatRupees } from '@kanjo/core';
import { PRODUCT_NAME } from '@/lib/brand';
import { clock, plainName } from '@/components/kanjo/format';
import { Notice } from '@/components/kanjo/notice';
import { EmptyNote, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { businessDetail } from '@/server/platform/businesses';
import { GST_RATES, REQUIRED_NUMBER, SAMPLE_GSTIN, STATES, phoneText } from '@/server/platform/rules';
import { requirePlatformAdmin } from '@/server/platform/session';
import { onDate, onDateAt } from '../../format';
import { describe } from './history';
import { AddOutletForm, OwnerPin, SalesSource, SettingsForm, StatusChange } from './panels';

export const metadata = { title: 'Business' };

/**
 * One business as the console runs it: whether it is running, its owner (and a new temporary PIN for them), its outlets
 * and where their sales come from, its settings, and the console's recent changes to it.
 */
export default async function BusinessPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  const detail = await businessDetail(id);
  if (!detail) notFound();
  const { business: b, outlets, owners, events } = detail;
  const suspended = b.status === 'suspended';
  const states = STATES.map((s) => s.name);

  return (
    <div className="max-w-2xl">
      <PageHeader
        title={b.name}
        back={{ href: '/platform', label: 'Businesses' }}
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {suspended ? <StatusBadge tone="stop">Suspended</StatusBadge> : <StatusBadge tone="ok">Active</StatusBadge>}
            <span>Set up {onDate(b.created_at)}</span>
          </span>
        }
      />

      {suspended ? (
        <div className="mb-10 space-y-4">
          <Notice tone="stop" title={`Suspended${b.suspended_at ? ` since ${onDateAt(b.suspended_at)}` : ''}`}>
            {b.suspended_reason ? <>Reason: {b.suspended_reason.replace(/[.\s]+$/, '')}. </> : null}Nobody in the
            business can sign in or change anything until it is reactivated.
          </Notice>
          <StatusChange businessId={b.id} name={b.name} status={b.status} />
        </div>
      ) : null}

      <Section title={owners.length > 1 ? 'Owners' : 'Owner'}>
        {owners.length ? (
          <ListCard>
            <ul className="divide-y">
              {owners.map((o) => (
                <li key={o.id} className="px-4 py-4 sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold">{plainName(o.name)}</p>
                      <p className="text-sm text-muted-foreground figures">{phoneText(o.phone) || 'No phone number'}</p>
                      {o.outlets.length ? (
                        <p className="mt-0.5 text-sm text-muted-foreground">{o.outlets.join(', ')}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {!o.live ? <StatusBadge tone="quiet">Access ended</StatusBadge> : null}
                      {o.lockedUntil ? (
                        <StatusBadge tone="wait">Locked until {clock(o.lockedUntil)}</StatusBadge>
                      ) : null}
                      {o.live && o.temporaryPin ? <StatusBadge tone="info">Hasn’t chosen a PIN yet</StatusBadge> : null}
                    </div>
                  </div>
                  {o.live ? (
                    <OwnerPin businessId={b.id} personId={o.id} name={plainName(o.name)} phone={phoneText(o.phone)} />
                  ) : null}
                </li>
              ))}
            </ul>
          </ListCard>
        ) : (
          <EmptyNote icon={UserRound}>No owner on record for this business.</EmptyNote>
        )}
      </Section>

      <Section
        title="Outlets"
        aside={`${outlets.length} ${outlets.length === 1 ? 'outlet' : 'outlets'}`}
        description="Where each outlet’s sales come from."
      >
        {outlets.length ? (
          <ListCard>
            <ul className="divide-y">
              {outlets.map((o) => (
                <li key={o.id} className="px-4 py-4 sm:px-5">
                  <p className="font-semibold">
                    {o.name}
                    {o.city ? <span className="font-normal text-muted-foreground"> · {o.city}</span> : null}
                  </p>
                  <SalesSource outletId={o.id} value={o.sales_source} floorLabel={`${PRODUCT_NAME} on the floor`} />
                </li>
              ))}
            </ul>
          </ListCard>
        ) : null}
        <AddOutletForm businessId={b.id} />
      </Section>

      <Section title="Settings">
        <div className="rounded-2xl bg-card p-4 sm:p-6">
          <SettingsForm
            businessId={b.id}
            states={states}
            sampleGstin={SAMPLE_GSTIN}
            requiredNumbers={REQUIRED_NUMBER}
            rates={GST_RATES.map((r) => ({ value: String(r.bp), label: r.label, note: r.note }))}
            initial={{
              name: b.name,
              legalName: b.legal_name ?? '',
              gstin: b.gstin ?? '',
              state: b.state && states.includes(b.state) ? b.state : '',
              gstRate: String(b.gst_rate_bp),
              address: b.address ?? '',
              serviceCharge: String(b.service_charge_bp / 100),
              discountLimit: formatRupees(b.discount_limit_kobo).replace('₹', ''),
            }}
          />
        </div>
      </Section>

      <Section title="Recent platform changes">
        {events.length ? (
          <ListCard>
            <ul className="divide-y">
              {events.map((e) => {
                const { title, details } = describe(e);
                return (
                  <li key={e.id} className="px-4 py-3.5 sm:px-5">
                    <p className="font-semibold">{title}</p>
                    {details ? <p className="mt-0.5 text-sm break-words text-foreground/80">{details}</p> : null}
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {e.by ? `${plainName(e.by)}, ` : ''}
                      {onDateAt(e.at)}
                    </p>
                  </li>
                );
              })}
            </ul>
          </ListCard>
        ) : (
          <EmptyNote icon={History}>No changes from the platform yet.</EmptyNote>
        )}
      </Section>

      {!suspended ? (
        <Section
          title="Suspend"
          description="Stops everyone in the business at once, for example while a bill is unpaid. Nothing is deleted."
        >
          <StatusChange businessId={b.id} name={b.name} status={b.status} />
        </Section>
      ) : null}
    </div>
  );
}
