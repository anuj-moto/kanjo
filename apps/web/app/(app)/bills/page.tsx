import { CircleCheck, CircleX, Clock, FileClock, Receipt, type LucideIcon } from 'lucide-react';
import { select } from '@/server/db';
import { myBills, type MyBill } from '@/server/documents';
import { canReceive, requireViewer } from '@/server/session';
import { EntrySheet } from '@/components/kanjo/entries/entry-sheet';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { clock, longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge, type Tone } from '@/components/kanjo/status';
import { AddPhoto } from './add-photo';

function standing(b: MyBill): { tone: Tone; icon: LucideIcon; label: string; why: string | null } {
  const x = b.exceptions.find((e) => e.status === 'open') ?? b.exceptions.at(-1);
  if (b.status === 'posted') {
    return {
      tone: 'ok',
      icon: CircleCheck,
      label: 'Posted',
      why: x?.resolution ? `Cleared${x.note ? `: ${x.note}` : ''}` : null,
    };
  }
  if (b.status === 'exception') {
    return {
      tone: 'wait',
      icon: Clock,
      label: x?.assigned_role === 'owner' ? 'With the owner' : 'With the GM',
      why: x?.reasons.join('; ') ?? null,
    };
  }
  if (b.status === 'rejected')
    return { tone: 'stop', icon: CircleX, label: 'Not posted', why: x?.note ?? x?.reasons.join('; ') ?? null };
  return {
    tone: 'quiet',
    icon: FileClock,
    label: 'Unfinished',
    why: 'Photos kept, never sent. Start a new bill to send it.',
  };
}

export default async function Bills() {
  const v = await requireViewer(canReceive);
  const bills = await myBills(v.person.id, v.outlet.id);
  const ids = bills.map((b) => b.id);
  const [sups, photos] = await Promise.all([
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`,
    ),
    ids.length
      ? select<{ id: number; kind: string; document_id: number }>(
          { personId: v.person.id },
          `evidence?select=id,kind,document_id&document_id=in.(${ids.join(',')})&order=id`,
        )
      : Promise.resolve([]),
  ]);
  const supplierName = new Map(sups.map((s) => [s.id, s.name]));
  const dayOf = (b: MyBill) => b.business_date ?? b.created_at.slice(0, 10);
  const days = [...new Set(bills.map(dayOf))];

  return (
    <>
      <PageHeader title="My bills" />
      {bills.length === 0 ? (
        <EmptyState icon={Receipt} title="No bills yet">
          Bills you receive show here, with whether they posted or are waiting for the GM.
        </EmptyState>
      ) : null}
      {days.map((day) => (
        <Section key={day} title={longDate(day)}>
          <ul className="divide-y overflow-hidden rounded-2xl bg-card">
            {bills
              .filter((b) => dayOf(b) === day)
              .map((b) => {
                const s = standing(b);
                const name =
                  (b.supplier_id && supplierName.get(b.supplier_id)) || b.printed_supplier || 'Supplier not picked';
                const amount = b.amount_kobo ?? b.blind_total_kobo;
                const mine = photos.filter((p) => p.document_id === b.id);
                const row = (
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span
                      className={`grid size-10 shrink-0 place-items-center rounded-md ${s.tone === 'ok' ? 'bg-success-soft text-success' : s.tone === 'wait' ? 'bg-warning-soft text-warning' : s.tone === 'stop' ? 'bg-danger-soft text-destructive' : 'bg-muted text-muted-foreground'}`}
                    >
                      <s.icon aria-hidden className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">
                        {name}
                        {b.invoice_no ? ` ${b.invoice_no}` : ''}
                      </div>
                      <div className="truncate text-sm text-muted-foreground">
                        {s.label}, {clock(b.submitted_at ?? b.created_at)}
                      </div>
                    </div>
                    {amount ? <Money kobo={amount} className="shrink-0 font-semibold" /> : null}
                  </div>
                );
                return (
                  <li key={b.id}>
                    <EntrySheet
                      row={row}
                      title={`${name}${b.invoice_no ? ` ${b.invoice_no}` : ''}`}
                      description={s.label}
                    >
                      <div className="space-y-4 px-5 pb-6">
                        <StatusBadge tone={s.tone} icon={s.icon}>
                          {s.label}
                        </StatusBadge>
                        {s.why ? <p className="text-muted-foreground">{s.why}</p> : null}
                        {amount ? <Money kobo={amount} variant="stat" className="block" /> : null}
                        <div className="grid grid-cols-2 gap-3">
                          {(
                            [
                              ['bill_photo', 'Bill photo'],
                              ['goods_photo', 'Goods photo'],
                            ] as const
                          ).map(([kind, label]) => {
                            const id = mine.filter((p) => p.kind === kind).at(-1)?.id;
                            return !id && b.status === 'exception' && !v.readOnly ? (
                              <AddPhoto key={kind} documentId={b.id} kind={kind} label={label} />
                            ) : (
                              <EvidenceImage key={kind} id={id} label={label} className="aspect-[3/4]" />
                            );
                          })}
                        </div>
                      </div>
                    </EntrySheet>
                  </li>
                );
              })}
          </ul>
        </Section>
      ))}
    </>
  );
}
