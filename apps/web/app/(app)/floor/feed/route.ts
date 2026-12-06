import { boardRev, feedViewer, floorBoard, takeData, takeRev, visitDetail, visitRev } from '@/server/floor';
import { feed } from '@/server/feed';
import { canServe } from '@/server/session';

/**
 * The Floor's live read, for the board (no query), taking an order (`?view=take`) or one table's bill (`?visit=<id>`).
 * Gated like the screens; unchanged since the client's last read, it answers an empty 304.
 */
export async function GET(request: Request) {
  const v = await feedViewer(canServe);
  if (v instanceof Response) return v;
  const q = new URL(request.url).searchParams;
  const visit = q.get('visit');
  if (visit !== null) {
    const rev = await visitRev(v, visit);
    if (rev === null) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return feed(request, rev, async () => visitDetail(v, visit));
  }
  if (q.get('view') === 'take') return feed(request, await takeRev(v), () => takeData(v));
  return feed(request, await boardRev(v), () => floorBoard(v));
}
