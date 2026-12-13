import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatRupees, moneyParts } from '@kanjo/core';
import { toBillRead } from '@kanjo/reader';
import { personNames } from '@/server/books';
import { select } from '@/server/db';
import { exceptionDetail } from '@/server/exceptions';
import { currentLines, orderTotal, type OrderRow } from '@/server/orders';
import { canResolve, has, requireViewer } from '@/server/session';
import { ChecksList } from '@/components/kanjo/checks-list';
import { EvidenceImage } from '@/components/kanjo/evidence-image';
import { kindLabel } from '@/components/kanjo/exception-kind';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { ResolvePanel } from './resolve-panel';

const qtyText = (milli: number) => String(milli / 1000);
const rupeeText = (kobo: number) => {
  const { sign, whole, fraction } = moneyParts(kobo);
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
};

export default async function ExceptionPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer(canResolve);
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const detail = await exceptionDetail(v.person.id, Number(id));
  if (!detail) notFound();
  const { x, doc, lines, runs, photos, reads } = detail;

  const [sups, names, orders] = await Promise.all([
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&active=is.true&order=name`,
    ),
    personNames([x.opened_by, ...runs.map((r) => r.run_by)]),
    doc.order_id
      ? select<OrderRow>(
          { personId: v.person.id },
          `orders?select=revision,standing,order_lines(revision,line_no,item,qty_milli,unit_price_kobo,amount_kobo)&id=eq.${doc.order_id}`,
        )
      : Promise.resolve([]),
  ]);
  const ordered = orders[0] ? { ...orderTotal(currentLines(orders[0])), standing: orders[0].standing } : null;
  const supplier = sups.find((s) => s.id === doc.supplier_id)?.name ?? doc.printed_supplier ?? 'Unknown supplier';
  const who = (p: string) => (p === v.person.id ? 'you' : plainName(names.get(p) ?? 'someone'));
  const latest = runs.length ? Math.max(...runs.map((r) => r.run_no)) : 0;
  const order = { C: 0, A: 1, P: 2, D: 3 } as const; // complete, adds up, makes sense, not a duplicate: as everywhere else
  const checks = runs.filter((r) => r.run_no === latest).sort((a, b) => order[a.code] - order[b.code]);
  const bill = photos.filter((p) => p.kind === 'bill_photo').at(-1)?.id;
  const goods = photos.filter((p) => p.kind === 'goods_photo').at(-1)?.id;
  const readTotals = [1, 2].map((n) => {
    const r = reads.find((x) => x.read_no === n && x.outcome === 'ok');
    return r ? toBillRead(r.fields).total : null;
  });

  // Who may act: the owner on anything here; the GM only on what's assigned to the GM; never whoever entered it (except the owner).
  const isOwner = has(v, 'owner');
  const self = x.opened_by === v.signedIn.id;
  const blocked = v.readOnly
    ? 'You are viewing as someone else, so nothing can be changed.'
    : x.status !== 'open'
      ? 'This bill is settled.'
      : x.assigned_role === 'owner' && !isOwner
        ? 'This one waits for the owner. You can see it, but only the owner can clear it.'
        : self && !isOwner
          ? 'You entered this bill, so the owner clears it.'
          : null;

  return (
    <>
      <PageHeader
        wide
        back={{ href: '/exceptions', label: isOwner ? 'Approvals' : 'Exceptions' }}
        title={`${supplier}${doc.invoice_no ? ` ${doc.invoice_no}` : ''}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="wait">{x.assigned_role === 'owner' ? 'With the owner' : 'With the GM'}</StatusBadge>
            <span>
              {kindLabel(x.kind)}. Entered by {who(x.opened_by)}, {dayOf(new Date(x.opened_at))} {clock(x.opened_at)}.
            </span>
          </span>
        }
      />

      <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-10">
        <div className="grid grid-cols-2 gap-3 lg:sticky lg:top-20 lg:grid-cols-1">
          <EvidenceImage id={bill} label="Bill photo" className="aspect-[3/4]" />
          <EvidenceImage id={goods} label="Goods photo" className="aspect-[3/4]" />
        </div>
        <div className="min-w-0">
          <Section title="What the bill says" className="lg:mt-0">
            <ListCard className="px-4">
              <Row label="Typed from the paper" note="Before the reading was shown">
                {doc.blind_total_kobo ? <Money kobo={doc.blind_total_kobo} /> : 'Not typed'}
              </Row>
              {reads.length ? (
                <Row label="Claude, reading 1">
                  {readTotals[0] !== null ? <Money kobo={readTotals[0]} /> : 'Unclear'}
                </Row>
              ) : null}
              {reads.length ? (
                <Row label="Claude, reading 2">
                  {readTotals[1] !== null ? <Money kobo={readTotals[1]} /> : 'Unclear'}
                </Row>
              ) : null}
              {doc.order_id ? (
                <Row
                  label={
                    <Link href={`/orders/${doc.order_id}`} className="text-brand">
                      {ordered?.standing ? 'Standing order' : 'The order'}
                    </Link>
                  }
                  note={
                    ordered && !ordered.complete
                      ? 'Some items had no price, so the total wasn’t compared'
                      : 'What it should have cost'
                  }
                >
                  {ordered ? <Money kobo={ordered.total} /> : 'Not visible'}
                </Row>
              ) : (
                <Row label="The order" note="Received without an order">
                  None
                </Row>
              )}
              <Row label="Paid" note={doc.bill_date ? `Bill dated ${longDate(doc.bill_date)}` : undefined}>
                {doc.mode === 'credit' ? 'On credit' : doc.mode === 'cash' ? 'Cash' : 'Not given'}
              </Row>
              <Row total label="Would post">
                {doc.amount_kobo ? <Money kobo={doc.amount_kobo} /> : 'Nothing yet'}
              </Row>
            </ListCard>
          </Section>

          <Section title="Why it stopped">
            <ChecksList checks={checks.map((c) => ({ code: c.code, name: c.name, ok: c.ok, detail: c.detail }))} />
          </Section>

          {lines.length ? (
            <Section title="Lines">
              <ListCard className="px-4">
                {lines.map((l) => (
                  <Row
                    key={l.line_no}
                    label={l.item}
                    note={`${qtyText(l.qty_milli)} × ${formatRupees(l.unit_price_kobo)}`}
                  >
                    <Money kobo={l.amount_kobo} />
                  </Row>
                ))}
              </ListCard>
            </Section>
          ) : null}

          <Section title="What to do">
            <ResolvePanel
              exceptionId={x.id}
              isOwner={isOwner}
              self={self}
              blocked={blocked}
              assignedRole={x.assigned_role}
              suppliers={sups}
              initial={{
                supplierId: doc.supplier_id ?? '',
                invoiceNo: doc.invoice_no ?? '',
                noInvoiceNo: doc.no_invoice_no,
                billDate: doc.bill_date ?? '',
                mode: doc.mode,
                total: doc.amount_kobo ? rupeeText(doc.amount_kobo) : '',
                lines: lines.map((l) => ({
                  item: l.item,
                  qty: qtyText(l.qty_milli),
                  unitPrice: rupeeText(l.unit_price_kobo),
                  amount: rupeeText(l.amount_kobo),
                })),
              }}
            />
          </Section>

          {runs.length > 4 || x.escalated_at ? (
            <Section title="History">
              <ListCard className="px-4">
                {[...new Set(runs.map((r) => r.run_no))]
                  .sort((a, b) => a - b)
                  .map((n) => {
                    const r = runs.find((y) => y.run_no === n)!;
                    return (
                      <Row
                        key={n}
                        label={n === 1 ? 'Sent' : `Re-checked (${n - 1})`}
                        note={`by ${who(r.run_by)}, ${dayOf(new Date(r.at))} ${clock(r.at)}`}
                      >
                        {r.verdict === 'post' ? 'Passed' : 'Stopped'}
                      </Row>
                    );
                  })}
                {x.escalated_at ? (
                  <Row label="Sent to the owner" note={`${dayOf(new Date(x.escalated_at))} ${clock(x.escalated_at)}`}>
                    {x.note ?? ''}
                  </Row>
                ) : null}
              </ListCard>
            </Section>
          ) : null}
        </div>
      </div>
    </>
  );
}
