import { floorChannels, requireFloor, takeData } from '@/server/floor';
import { liveConfig } from '@/server/live';
import { canServe } from '@/server/session';
import { TakeOrder } from './take-order';

export const metadata = { title: 'Take an order' };

/** A waiter's own order for a table: choose the table (unless it came with the link), the dishes, then Send. */
export default async function TakePage({ searchParams }: { searchParams: Promise<{ table?: string | string[] }> }) {
  const v = await requireFloor(canServe);
  const { table } = await searchParams;
  const [data, channels] = await Promise.all([takeData(v), floorChannels(v.outlet.id)]);
  const chosen = typeof table === 'string' && data.tables.some((t) => t.id === table) ? table : null;
  return <TakeOrder initial={data} config={liveConfig()} channels={channels} initialTable={chosen} />;
}
