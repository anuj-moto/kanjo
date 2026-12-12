import { notFound } from 'next/navigation';
import { ExternalLink } from 'lucide-react';
import { KIND_LABEL, mapsLink, type OutletKind } from '@/lib/outlets';
import { prettyPhone } from '@kanjo/core';
import { PRODUCT_NAME, SUPPORT_LINE } from '@/lib/brand';
import { businessDetails, outletDetails } from '@/server/outlets';
import { has, requireViewer } from '@/server/session';
import { Card } from '@/components/ui/card';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { lockTimeLabel } from '@kanjo/core';
import { dayLock } from '@/server/books';
import { OutletDetailsForm } from './details-form';
import { DayLockForm } from './lock-form';

export const metadata = { title: 'Outlet details' };

/** The outlet on screen: what kind of place, where it is, how to reach it, hours, seats, FSSAI licence number and the name on its POS report. The owner edits it. */
export default async function OutletDetails() {
  const v = await requireViewer((v) => has(v, 'owner', 'gm', 'accountant'));
  const [d, business, lock] = await Promise.all([
    outletDetails(v.person.id, v.outlet.id),
    businessDetails(v.person.id, v.outlet.businessId),
    dayLock(v.outlet.id),
  ]);
  if (!d) notFound();
  const canEdit = has(v, 'owner') && !v.readOnly;
  const canSetLock = has(v, 'owner', 'gm') && !v.readOnly;
  const map = mapsLink(d.address, d.city);
  const none = <span className="text-muted-foreground">Not given</span>;
  const inbox = process.env.POSTMARK_INBOUND_ADDRESS?.trim() || null;
  const mapLink = map ? (
    <a
      href={map}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-brand"
    >
      <ExternalLink aria-hidden className="size-4" />
      Open in Maps
    </a>
  ) : null;

  return (
    <div className="max-w-2xl">
      <PageHeader title={d.name} />
      {canEdit ? (
        <Card className="p-5 sm:p-6">
          <OutletDetailsForm
            initial={{
              kind: d.kind ?? '',
              address: d.address ?? '',
              city: d.city ?? '',
              phone: d.phone,
              email: d.email ?? '',
              hours: d.hours ?? '',
              seats: d.seats?.toString() ?? '',
              taxId: d.tax_id ?? '',
              posTag: d.pos_tag ?? '',
            }}
          />
          {mapLink ? <div className="mt-2">{mapLink}</div> : null}
        </Card>
      ) : (
        <Section title="Details" className="mt-6">
          <ListCard className="px-4">
            <Row label="Kind of place">{d.kind ? KIND_LABEL[d.kind as OutletKind] : none}</Row>
            <Row label="Address" note={mapLink}>
              {d.address || d.city ? (
                <span className="block max-w-[14rem] text-right">{[d.address, d.city].filter(Boolean).join(', ')}</span>
              ) : (
                none
              )}
            </Row>
            <Row label="Phone">
              {d.phone ? (
                <a href={`tel:${d.phone}`} className="font-semibold text-brand">
                  {prettyPhone(d.phone)}
                </a>
              ) : (
                none
              )}
            </Row>
            <Row label="Email">
              {d.email ? (
                <a href={`mailto:${d.email}`} className="font-semibold text-brand">
                  {d.email}
                </a>
              ) : (
                none
              )}
            </Row>
            <Row label="Opening hours">{d.hours ?? none}</Row>
            <Row label="Seats">{d.seats ?? none}</Row>
            <Row label="FSSAI licence no.">{d.tax_id ?? none}</Row>
            <Row label="Name on the POS report">{d.pos_tag ?? none}</Row>
          </ListCard>
        </Section>
      )}
      <Section
        title="Day lock"
        className="mt-8"
        description="When a business day stops taking entries. After that, anything late posts to the day it arrives, linked back."
      >
        {canSetLock ? (
          <Card className="p-5 sm:p-6">
            <DayLockForm key={`${lock.auto}:${lock.time}`} initial={lock} />
          </Card>
        ) : (
          <ListCard className="px-4">
            <Row label="Days lock" note="Set by the owner or the GM">
              {lock.auto
                ? `By themselves, ${lockTimeLabel(lock.time)} the next day`
                : 'When the owner or the GM locks them'}
            </Row>
          </ListCard>
        )}
      </Section>
      {business ? (
        <Section
          title="Business"
          className="mt-8"
          description={`${business.name}, as set up when it joined ${PRODUCT_NAME}. ${has(v, 'owner') ? `To change these, ${SUPPORT_LINE}.` : 'The owner can have them changed.'}`}
        >
          <ListCard className="px-4">
            <Row label="Legal name">{business.legal_name ?? none}</Row>
            <Row label="GSTIN">
              {business.gstin ? <span className="font-mono text-sm">{business.gstin}</span> : none}
            </Row>
            <Row label="State">{business.state ?? none}</Row>
            <Row label="GST rate on food">{business.gst_rate_bp / 100}%</Row>
          </ListCard>
        </Section>
      ) : null}
      <Section title="POS report by email" className="mt-8">
        <ListCard className="space-y-2 px-4 py-4 text-sm">
          {inbox ? (
            <>
              <p>
                Forward the POS day-end report to <span className="font-semibold break-all">{inbox}</span>.
              </p>
              <p className="text-muted-foreground">
                {d.pos_tag ? (
                  <>
                    A report that carries &ldquo;{d.pos_tag}&rdquo; lands on this outlet&apos;s Close the day, ready for
                    the GM to check and save.
                  </>
                ) : (
                  <>
                    Set the name or code this outlet&apos;s POS prints on the report{canEdit ? ' above' : ''}, so a
                    report finds its way here.
                  </>
                )}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">
              Email intake isn&apos;t set up yet. Until it is, the GM uploads the report on Close the day.
            </p>
          )}
        </ListCard>
      </Section>
    </div>
  );
}
