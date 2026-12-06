import { notFound } from 'next/navigation';
import { floorChannels, requireFloor, visitDetail } from '@/server/floor';
import { liveConfig } from '@/server/live';
import { canServe } from '@/server/session';
import { VisitView } from './visit-view';

export const metadata = { title: 'Table bill' };

/** One table's visit: its dishes, the running bill, Show bill, Take payment, and (for managers) Reopen bill. */
export default async function VisitPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireFloor(canServe);
  const { id } = await params;
  const detail = await visitDetail(v, id);
  if (!detail) notFound();
  const channels = await floorChannels(v.outlet.id);
  return <VisitView initial={detail} config={liveConfig()} channels={channels} />;
}
