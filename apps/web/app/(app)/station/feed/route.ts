import { feedViewer, stationBoard, stationRev } from '@/server/floor';
import { feed } from '@/server/feed';
import { canCook } from '@/server/session';

/** The Station's live read: every active station's open tickets and the dishes, gated like the screen; 304 when unchanged. */
export async function GET(request: Request) {
  const v = await feedViewer(canCook);
  if (v instanceof Response) return v;
  return feed(request, await stationRev(v), () => stationBoard(v));
}
