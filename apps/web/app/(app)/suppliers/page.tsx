import Link from 'next/link';
import { MessageCircle, Phone, Store } from 'lucide-react';
import { splitPhone } from '@kanjo/core';
import { personNames, supplierBalances } from '@/server/books';
import { has, requireViewer } from '@/server/session';
import { supplierAliases, supplierDirectory, type SupplierRow } from '@/server/suppliers';
import { plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { AddSupplier, DecideSupplier, EditSupplier, SupplierNames } from './supplier-forms';
import { Disclosure } from '@/components/kanjo/disclosure';
import { SearchField, SearchGroup, SearchHit, SearchNone, SearchScope } from '@/components/kanjo/search-filter';

const digits = (p: string) => p.replace(/\D/g, '');

/** The supplier list. The owner and the accountant also see what is owed to each; the GM proposes new suppliers. */
export default async function Suppliers() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant', 'gm'));
  const isOwner = has(v, 'owner');
  const canEdit = has(v, 'gm', 'owner') && !v.readOnly;
  const seesBalances = has(v, 'owner', 'accountant');
  const [list, balances, aliases] = await Promise.all([
    supplierDirectory(v.person.id, v.outlet.id),
    seesBalances ? supplierBalances({ personId: v.person.id }, v.outlet.id) : Promise.resolve([]),
    supplierAliases(v.person.id, v.outlet.id),
  ]);
  const names = await personNames(list.map((s) => s.requested_by));
  const owedTo = new Map(balances.map((b) => [b.supplier_id, b.owed_kobo]));
  const owed = balances.reduce((t, r) => t + r.owed_kobo, 0);
  const pending = list.filter((s) => s.approval === 'pending');
  const live = list.filter((s) => s.approval === 'approved' && s.active);
  const stopped = list.filter((s) => s.approval === 'approved' && !s.active);
  const turnedDown = list.filter((s) => s.approval === 'rejected');
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));
  // A supplier can be found by its name, what it supplies, its contact, its number, or any name it uses on bills.
  const findBy = (s: SupplierRow) =>
    [s.name, s.supplies, s.contact_name, s.phone, ...aliases.filter((a) => a.supplier_id === s.id).map((a) => a.alias)]
      .filter(Boolean)
      .join(' ');

  const card = (s: SupplierRow) => (
    <SearchHit key={s.id} text={findBy(s)}>
      <li className="px-4 py-3.5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              {seesBalances ? (
                <Link
                  href={`/suppliers/${s.id}`}
                  className="inline-flex min-h-9 items-center truncate font-semibold text-brand underline-offset-4 hover:underline pointer-coarse:min-h-11"
                >
                  {s.name}
                </Link>
              ) : (
                <span className="truncate font-semibold">{s.name}</span>
              )}
              {seesBalances && s.approval === 'approved' ? (
                <Money kobo={owedTo.get(s.id) ?? 0} className="shrink-0 font-semibold" />
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {[
                s.supplies,
                s.contact_name,
                s.payment_terms_days !== null ? `pay within ${s.payment_terms_days} days` : null,
              ]
                .filter(Boolean)
                .join(', ') || 'No details yet'}
            </p>
            {s.phone ? (
              <span className="mt-2 flex flex-wrap gap-2">
                <a
                  href={`https://wa.me/${digits(s.phone)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-success-soft px-3.5 text-sm font-semibold text-success pointer-coarse:h-11"
                >
                  <MessageCircle aria-hidden className="size-4" />
                  WhatsApp
                </a>
                <a
                  href={`tel:${s.phone.replace(/[^\d+]/g, '')}`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-muted px-3.5 text-sm font-semibold figures pointer-coarse:h-11"
                >
                  <Phone aria-hidden className="size-4" />
                  {s.phone}
                </a>
              </span>
            ) : null}
          </div>
          {canEdit && s.approval === 'approved' ? (
            <EditSupplier
              id={s.id}
              name={s.name}
              initial={{
                name: s.name,
                phone: splitPhone(s.phone).national,
                country: splitPhone(s.phone).iso,
                contact: s.contact_name ?? '',
                supplies: s.supplies ?? '',
                terms: s.payment_terms_days?.toString() ?? '',
              }}
            />
          ) : null}
        </div>
        {canEdit && s.approval === 'approved' ? (
          <Disclosure
            className="mt-2"
            label={
              <>
                Names on bills
                {aliases.filter((a) => a.supplier_id === s.id).length
                  ? ` (${aliases.filter((a) => a.supplier_id === s.id).length})`
                  : ''}
              </>
            }
          >
            <SupplierNames
              id={s.id}
              names={aliases.filter((a) => a.supplier_id === s.id)}
              owner={isOwner}
              active={s.active}
            />
          </Disclosure>
        ) : null}
      </li>
    </SearchHit>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader title="Suppliers" action={canEdit ? <AddSupplier isOwner={isOwner} /> : undefined} />

      {pending.length ? (
        <Section title={isOwner ? 'Waiting for you' : 'Waiting for the owner'} aside={`${pending.length}`}>
          <ul className="space-y-2.5">
            {pending.map((s) => (
              <li key={s.id} className="rounded-2xl bg-card p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{s.name}</span>
                  <StatusBadge tone="wait">New supplier</StatusBadge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {[
                    s.supplies,
                    s.contact_name,
                    s.phone,
                    s.payment_terms_days !== null ? `pay within ${s.payment_terms_days} days` : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  . Proposed by {who(s.requested_by)}.
                </p>
                {isOwner && !v.readOnly ? <DecideSupplier id={s.id} name={s.name} /> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <SearchScope>
        <Section title="Supplier list" aside={`${live.length}`}>
          {live.length + stopped.length > 1 ? (
            <SearchField label="Search suppliers" placeholder="Search by name or goods" className="mb-3" />
          ) : null}
          {live.length ? (
            <SearchGroup texts={live.map(findBy)}>
              <ListCard>
                <ul className="divide-y">{live.map(card)}</ul>
              </ListCard>
            </SearchGroup>
          ) : (
            <EmptyState icon={Store} title="No suppliers yet">
              Add the people you buy from.
            </EmptyState>
          )}
          <SearchNone texts={[...live, ...stopped].map(findBy)}>
            No supplier matches that. Check the spelling, or try what they supply.
          </SearchNone>
          {seesBalances ? (
            <ListCard className="mt-3 px-4">
              <Row total label="Owed to suppliers">
                <Money kobo={owed} />
              </Row>
            </ListCard>
          ) : null}
        </Section>

        {stopped.length ? (
          <SearchGroup texts={stopped.map(findBy)}>
            <Section title="Switched off" aside={`${stopped.length}`}>
              <ListCard>
                <ul className="divide-y">{stopped.map(card)}</ul>
              </ListCard>
            </Section>
          </SearchGroup>
        ) : null}
      </SearchScope>

      {turnedDown.length ? (
        <Section title="Not approved">
          <ListCard className="px-4">
            {turnedDown.map((s) => (
              <Row key={s.id} label={s.name} note={s.decision_note ?? undefined}>
                {''}
              </Row>
            ))}
          </ListCard>
        </Section>
      ) : null}
    </div>
  );
}
