import { notFound } from 'next/navigation';
import { clock, dayOf } from '@/components/kanjo/format';
import { ReceiptSheet } from '@/components/kanjo/floor/receipt-sheet';
import { requireFloor, visitDetail } from '@/server/floor';
import { canServe } from '@/server/session';

export const metadata = { title: 'Print the bill' };

/** A table's bill laid out for a receipt printer, printed from the browser. Anyone who serves the floor. */
export default async function PrintBill({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireFloor(canServe);
  const { id } = await params;
  const detail = await visitDetail(v, id);
  if (!detail) notFound();
  const now = new Date();
  return <ReceiptSheet d={detail} printedAt={`${dayOf(now)}, ${clock(now)}`} />;
}
