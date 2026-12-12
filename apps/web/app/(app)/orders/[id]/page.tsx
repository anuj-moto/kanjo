import { notFound } from 'next/navigation';
import { CircleCheck, MessageCircle } from 'lucide-react';
import { formatRupees, orderMessage, whatsappLink } from '@kanjo/core';
import { personNames } from '@/server/books';
import { currentLines, expectedOn, orderDetail, orderTotal, pricesBySupplier, qtyText } from '@/server/orders';
import { canSeeOrders, has, requireViewer, today } from '@/server/session';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ORDER_STATUS, whenLabel } from '@/components/kanjo/orders/order-card';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { ReviewPanel, SentPanel, StandingSwitch } from './review-panel';

const when = (at: string) => `${dayOf(new Date(at))} ${clock(at)}`;

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer(canSeeOrders);
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const detail = await orderDetail(v.person.id, Number(id));
  if (!detail || detail.o.outlet_id !== v.outlet.id) notFound();
  const { o, deliveries, request } = detail;
  const day = today();
  const lines = currentLines(o);
  const t = orderTotal(lines);
  const supplier = o.suppliers?.name ?? 'Supplier';
  const [names, prices] = await Promise.all([
    personNames([o.created_by, o.escalated_by, o.decided_by, o.sent_by, ...deliveries.map((d) => d.marked_by)]),
    pricesBySupplier(v.outlet.id),
  ]);
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));

  // Who may act: the owner on anything still open; the GM on the chef's orders; never whoever placed it (except the owner).
  const isOwner = has(v, 'owner');
  const isGm = has(v, 'gm');
  const self = o.created_by === v.signedIn.id;
  const open = o.status === 'submitted' || o.status === 'escalated';
  const blocked = v.readOnly
    ? 'You are viewing as someone else, so nothing can be changed.'
    : !(isOwner || isGm)
      ? 'Only the GM or the owner decides orders.'
      : o.status === 'escalated' && !isOwner
        ? 'The GM sent this on to the owner. You can see it, but only the owner decides it.'
        : self && !isOwner
          ? 'You placed this order, so the owner decides it.'
          : null;
  const running = o.standing && o.standing_until === null;
  const expectedToday = expectedOn(o, day) && !deliveries.some((d) => d.delivery_date === day);
  const message = orderMessage(
    supplier,
    o.for_date,
    lines.map((l) => ({ item: l.item, qty: l.qty_milli / 1000 })),
    running,
    v.outlet.name,
  );
  const s = ORDER_STATUS[o.status];

  return (
    <div className="max-w-2xl">
      <PageHeader
        back={{ href: '/orders', label: 'Orders' }}
        title={supplier}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
            <span>
              {whenLabel(o)}. Asked by {who(o.created_by)}, {when(o.created_at)}.
            </span>
          </span>
        }
      />

      {o.self_approved ? (
        <p className="mb-4 rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
          The owner&apos;s own order, marked self-approved for the accountant.
        </p>
      ) : null}

      {request ? (
        <Section title="The chef’s message">
          <blockquote className="rounded-xl bg-card px-4 py-3 text-[0.9375rem] whitespace-pre-line">
            {request.text}
          </blockquote>
        </Section>
      ) : null}

      <Section title="Items" aside={o.revision > 1 ? 'Changed by the reviewer' : undefined}>
        <ListCard className="px-4">
          {lines.map((l) => (
            <Row
              key={l.line_no}
              label={l.item}
              note={
                l.unit_price_kobo !== null
                  ? `${qtyText(l.qty_milli)} × ${formatRupees(l.unit_price_kobo)}`
                  : `${qtyText(l.qty_milli)}, new item: no price yet`
              }
            >
              {l.amount_kobo !== null ? (
                <Money kobo={l.amount_kobo} />
              ) : (
                <span className="text-muted-foreground">No price</span>
              )}
            </Row>
          ))}
          <Row
            total
            label="Should cost"
            note={
              t.complete
                ? 'At the last approved prices. The bill is checked against this, within 5%.'
                : 'Some items have no price yet, so the bill’s total isn’t checked against the order.'
            }
          >
            <Money kobo={t.total} />
            {t.complete ? '' : '+'}
          </Row>
        </ListCard>
      </Section>

      {o.note ? (
        <Section title="Note">
          <p className="rounded-xl bg-card px-4 py-3">{o.note}</p>
        </Section>
      ) : null}

      {open ? (
        <Section title="What to do">
          <ReviewPanel
            orderId={o.id}
            canEscalate={o.status === 'submitted' && isGm && !isOwner}
            blocked={blocked}
            self={self && isOwner}
            initial={lines.map((l) => ({ item: l.item, qty: qtyText(l.qty_milli) }))}
            prices={prices[o.supplier_id] ?? {}}
            standing={o.standing}
          />
        </Section>
      ) : null}

      {o.status === 'approved' ? (
        <Section title="Send to the supplier">
          <div className="space-y-3">
            <pre className="rounded-2xl bg-card px-4 py-3 font-sans text-[0.9375rem] whitespace-pre-wrap">
              {message}
            </pre>
            <Button asChild size="lg" className="w-full bg-[#1f8f4e] text-white hover:bg-[#1a7a43]">
              <a href={whatsappLink(message, o.suppliers?.phone)} target="_blank" rel="noopener noreferrer">
                <MessageCircle aria-hidden />
                Send on WhatsApp
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">
              Opens WhatsApp with the message filled in
              {o.suppliers?.phone ? `, in ${supplier}'s chat` : `. Pick ${supplier}'s chat`}. Press send yourself.
              Prices aren&apos;t in the message.
            </p>
            {o.sent_at ? (
              <p className="flex items-start gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm text-success">
                <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  Sent to the supplier by {who(o.sent_by)}, {when(o.sent_at)}.{o.sent_note ? ` “${o.sent_note}”` : ''}
                </span>
              </p>
            ) : (isOwner || isGm) && !v.readOnly ? (
              <SentPanel
                orderId={o.id}
                forDate={o.for_date}
                today={day}
                canMoveDay={!o.standing && !deliveries.length}
              />
            ) : null}
            {isOwner || isGm ? <StandingSwitch orderId={o.id} running={running} disabled={v.readOnly} /> : null}
            {o.standing && o.standing_until ? (
              <p className="text-sm text-muted-foreground">Stopped: last expected {longDate(o.standing_until)}.</p>
            ) : null}
          </div>
        </Section>
      ) : null}

      {o.status === 'approved' ? (
        <Section title="Deliveries">
          <ListCard className="px-4">
            {expectedToday ? (
              <Row label="Today" note="Not received yet">
                <StatusBadge tone="wait">Expected</StatusBadge>
              </Row>
            ) : null}
            {deliveries.map((d) => (
              <Row
                key={d.delivery_date}
                label={longDate(d.delivery_date)}
                note={
                  d.status === 'received'
                    ? `Received by ${who(d.marked_by)}, ${clock(d.marked_at)}`
                    : `Marked by ${who(d.marked_by)}, ${clock(d.marked_at)}${d.note ? `: “${d.note}”` : ''}`
                }
              >
                {d.status === 'received' ? (
                  <StatusBadge tone="ok">Received</StatusBadge>
                ) : (
                  <StatusBadge tone="stop">Didn&apos;t come</StatusBadge>
                )}
              </Row>
            ))}
            {!expectedToday && !deliveries.length ? (
              <p className="py-4 text-muted-foreground">
                {o.for_date > day ? `Expected ${longDate(o.for_date)}.` : 'Nothing recorded.'}
              </p>
            ) : null}
          </ListCard>
        </Section>
      ) : null}

      <Section title="History">
        <ListCard className="px-4">
          <Row label="Asked" note={`by ${who(o.created_by)}, ${when(o.created_at)}`}>
            {o.request_id ? 'From a message' : 'Typed in'}
          </Row>
          {o.escalated_at ? (
            <Row label="Sent to the owner" note={`by ${who(o.escalated_by)}, ${when(o.escalated_at)}`}>
              {o.escalated_by === o.created_by ? 'Placed by the GM' : ''}
            </Row>
          ) : null}
          {o.decided_at ? (
            <Row
              label={o.status === 'rejected' ? 'Rejected' : 'Approved'}
              note={`by ${who(o.decided_by)}, ${when(o.decided_at)}`}
            >
              {o.self_approved ? <StatusBadge tone="wait">Self-approved</StatusBadge> : ''}
            </Row>
          ) : null}
        </ListCard>
      </Section>
    </div>
  );
}
