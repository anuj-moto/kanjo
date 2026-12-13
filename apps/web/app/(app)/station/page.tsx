import { floorChannels, requireFloor, stationBoard } from '@/server/floor';
import { liveConfig } from '@/server/live';
import { canCook } from '@/server/session';
import { StationScreen } from './station-screen';

export const metadata = { title: 'Station' };

/**
 * The kitchen's and the bar's screen, made for a tablet on the wall: tickets by station, Start and Ready. The station
 * chosen stays in the address (`?station=`), so a tablet can be left on its own station.
 */
export default async function StationPage({
  searchParams,
}: {
  searchParams: Promise<{ station?: string | string[] }>;
}) {
  const v = await requireFloor(canCook);
  const { station } = await searchParams;
  const [board, channels] = await Promise.all([stationBoard(v), floorChannels(v.outlet.id)]);
  const chosen = board.stations.find((s) => s.id === station)?.id ?? board.stations[0]?.id ?? null;
  return <StationScreen initial={board} config={liveConfig()} channels={channels} initialStation={chosen} />;
}
