import Link from 'next/link';
import { CircleCheck, Clock } from 'lucide-react';
import { cn } from 'cn';

import { select } from '@/server/db';
import { personNames } from '@/server/books';
import { openExceptions, type ExceptionItem } from '@/server/exceptions';
import { canResolve, has, requireViewer } from '@/server/session';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { kindLabel } from '@/components/kanjo/exception-kind';
import { clock, dayOf, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';

/**
 * One stopped bill as a list row: who and how much, the reason in a sentence, then where it came from. The bill photo
 * shows when there is one; otherwise a clock, amber when it's this person's turn. The detail screen has the rest.
 */
function Item({
  x,
  supplier,
  by,
  photo,
  mine,
}: {
  x: ExceptionItem;
  supplier: string;
  by: string;
  photo: number | undefined;
  mine: boolean;
}) {
  const d = x.documents;
  return (
    <Link
      href={`/exceptions/${x.id}`}
      className="flex items-start gap-3.5 px-4 py-4 transition-colors hover:bg-accent/50 active:bg-accent/70"
    >
      {photo ? (
        <EvidenceImage id={photo} label="Bill photo" link={false} className="size-11 shrink-0" />
      ) : (
        <span
          className={cn(
            'grid size-11 shrink-0 place-items-center rounded-md',
            mine ? 'bg-warning-soft text-warning' : 'bg-muted text-muted-foreground',
          )}
        >
          <Clock aria-hidden className="size-5" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate font-semibold">{supplier}</span>
          {d.amount_kobo ? <Money kobo={d.amount_kobo} className="shrink-0 font-semibold" /> : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{x.reasons[0] ?? kindLabel(x.kind)}</p>
        <p className="mt-1.5 truncate text-xs text-muted-foreground">
          {d.invoice_no ? `${d.invoice_no}, ` : ''}by {by}, {dayOf(new Date(x.opened_at))} {clock(x.opened_at)}
        </p>
      </div>
    </Link>
  );
}

export default async function Exceptions() {
  const v = await requireViewer(canResolve);
  const isOwner = has(v, 'owner');
  const items = await openExceptions(v.person.id, v.outlet.id);
  const docIds = items.map((x) => x.documents.id);
  const [names, sups, photos] = await Promise.all([
    personNames(items.map((x) => x.opened_by)),
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`,
    ),
    docIds.length
      ? select<{ id: number; document_id: number }>(
          { personId: v.person.id },
          `evidence?select=id,document_id&kind=eq.bill_photo&document_id=in.(${docIds.join(',')})&order=id.desc`,
        )
      : Promise.resolve([]),
  ]);
  const supplierName = new Map(sups.map((s) => [s.id, s.name]));
  const photoOf = new Map<number, number>();
  for (const p of photos) if (!photoOf.has(p.document_id)) photoOf.set(p.document_id, p.id);

  const mineRole = isOwner ? 'owner' : 'gm';
  const mine = items.filter((x) => x.assigned_role === mineRole);
  const others = items.filter((x) => x.assigned_role !== mineRole);
  const card = (x: ExceptionItem, own: boolean) => {
    const by = x.opened_by === v.person.id ? 'you' : plainName(names.get(x.opened_by) ?? 'someone');
    const supplier =
      (x.documents.supplier_id && supplierName.get(x.documents.supplier_id)) ||
      x.documents.printed_supplier ||
      'Unknown supplier';
    return (
      <li key={x.id}>
        <Item x={x} supplier={supplier} by={by} photo={photoOf.get(x.documents.id)} mine={own} />
      </li>
    );
  };

  return (
    <>
      <PageHeader title={isOwner ? 'Approvals' : 'Exceptions'} />
      <Section title="Waiting for you" aside={mine.length ? `${mine.length}` : undefined}>
        {mine.length ? (
          <ListCard>
            <ul className="divide-y">{mine.map((x) => card(x, true))}</ul>
          </ListCard>
        ) : (
          <EmptyState icon={CircleCheck} title="All caught up">
            When a check stops a bill, it shows here with its photo and the reason.
          </EmptyState>
        )}
      </Section>
      {others.length ? (
        <Section title={isOwner ? 'With the GM' : 'With the owner'} aside={`${others.length}`}>
          <ListCard>
            <ul className="divide-y">{others.map((x) => card(x, isOwner))}</ul>
          </ListCard>
        </Section>
      ) : null}
    </>
  );
}
