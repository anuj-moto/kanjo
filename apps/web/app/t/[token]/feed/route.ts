import { feed } from '@/server/feed';
import { guestDevice, isTableCode, view } from '@/server/guest';
import { GONE, NOT_HERE, failed, refuse, sameOrigin } from '../guard';

/**
 * GET /t/<table code>/feed: the guest page's whole state for this phone, read again whenever something may have
 * changed. An empty 304 while nothing has (the same rev); 404 once the code stops working. The first call from a new
 * phone gives it its device cookie (a page can't set one).
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isTableCode(token)) return refuse(404, GONE);
  if (!sameOrigin(request, false)) return refuse(403, NOT_HERE);

  const { device, isNew } = await guestDevice();
  let state;
  try {
    state = await view(token, device);
  } catch (e) {
    return failed(e, 'feed', [token, device]);
  }
  if (!state) return refuse(404, GONE);
  const current = state;
  // The rev is the outlet's, not the phone's: a phone that has only now been given its device can't already hold what
  // this device sees, whatever ETag it sends, so it always gets the whole state.
  return feed(isNew ? new Request(request.url) : request, current.rev, async () => current);
}
