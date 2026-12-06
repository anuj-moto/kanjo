import { z } from 'zod';
import { askForBill, guestDevice, isTableCode } from '@/server/guest';
import { GONE, NOT_HERE, UNCLEAR, failed, readJson, refuse, reply, sameOrigin } from '../guard';

const Ask = z.object({}).strict(); // nothing to send: the phone and the table say whose bill

/** POST /t/<table code>/bill: ask the waiter for the bill (a phone joined to the table's bill). */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isTableCode(token)) return refuse(404, GONE);
  if (!sameOrigin(request, true)) return refuse(403, NOT_HERE);
  const body = await readJson(request);
  if (!body.ok) return body.response;
  if (!Ask.safeParse(body.value).success) return refuse(400, UNCLEAR);

  const { device } = await guestDevice();
  try {
    await askForBill(token, device);
    return reply({ ok: true });
  } catch (e) {
    return failed(e, 'bill', [token, device]);
  }
}
