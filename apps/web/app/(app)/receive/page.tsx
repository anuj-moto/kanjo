import { select } from '@/server/db';
import { expectedDeliveries, qtyText } from '@/server/orders';
import { calendarDate, canReceive, requireViewer, today } from '@/server/session';
import { longDate } from '@/components/kanjo/format';
import { ReceiveFlow } from './_flow/receive-flow';
import type { ExpectedItem } from './_flow/state';

export default async function Receive() {
  const v = await requireViewer(canReceive);
  const [suppliers, deliveries] = await Promise.all([
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&active=is.true&order=name`,
    ),
    expectedDeliveries(v.person.id, v.outlet.id),
  ]);
  // What's still to come sits first; what's done stays below it for the record.
  const expected: ExpectedItem[] = deliveries
    .map((e) => ({
      orderId: e.order_id,
      supplierId: e.supplier_id,
      supplierName: e.supplierName,
      standing: e.standing,
      total: e.total_kobo,
      priced: e.priced,
      status: e.status,
      note: e.note,
      items: e.lines.map((l) => `${l.item} ${qtyText(l.qty_milli)}`).join(', '),
    }))
    .sort((a, b) => Number(a.status !== 'expected') - Number(b.status !== 'expected'));
  // Everything that differs between server and browser (the one-time key, formatted dates) is decided here, once.
  return (
    <ReceiveFlow
      suppliers={suppliers}
      expected={expected}
      initialKey={crypto.randomUUID()}
      billDate={calendarDate()}
      businessDayLabel={longDate(today())}
      outletName={v.outlet.name}
      readOnly={v.readOnly}
    />
  );
}
