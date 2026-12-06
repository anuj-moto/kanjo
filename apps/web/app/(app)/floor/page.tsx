import { floorBoard, floorChannels, requireFloor } from '@/server/floor';
import { liveConfig } from '@/server/live';
import { canServe } from '@/server/session';
import { FloorBoard } from './board';

export const metadata = { title: 'Floor' };

/** Waiters, the GM and the owner live here during service. Outlets that don't run tables have no Floor. */
export default async function FloorPage() {
  const v = await requireFloor(canServe);
  const [board, channels] = await Promise.all([floorBoard(v), floorChannels(v.outlet.id)]);
  return <FloorBoard initial={board} config={liveConfig()} channels={channels} />;
}
