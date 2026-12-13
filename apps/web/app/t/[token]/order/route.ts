import { z } from 'zod';
import { cancel, guestDevice, isTableCode, order } from '@/server/guest';
import { GONE, NOT_HERE, UNCLEAR, clientIp, failed, readJson, refuse, reply, sameOrigin } from '../guard';

// The same limits as place_guest_order's: up to 30 dishes, 20 of one dish and 40 in all, a note of up to 120 characters.
const Place = z
  .object({
    key: z.uuid(), // one per press of Place order, sent again on a retry
    lines: z
      .array(
        z.object({
          dish_id: z.uuid(),
          qty: z.number().int().min(1).max(20),
          note: z
            .string()
            .trim()
            .max(120)
            .nullish()
            .transform((n) => n || null),
        }),
      )
      .min(1)
      .max(30),
  })
  .refine((b) => b.lines.reduce((t, l) => t + l.qty, 0) <= 40);

const Cancel = z.object({ order_id: z.number().int().positive() });

type Ctx = { params: Promise<{ token: string }> };

/** POST /t/<table code>/order: send an order to the waiter. Only dish ids, counts and notes are taken from the phone. */
export async function POST(request: Request, { params }: Ctx) {
  const { token } = await params;
  if (!isTableCode(token)) return refuse(404, GONE);
  if (!sameOrigin(request, true)) return refuse(403, NOT_HERE);
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const input = Place.safeParse(body.value);
  if (!input.success) return refuse(400, UNCLEAR);

  const { device } = await guestDevice();
  const ip = clientIp(request);
  try {
    return reply({ order_id: await order(token, device, ip, input.data.lines, input.data.key) });
  } catch (e) {
    return failed(e, 'order', [token, device, ip]);
  }
}

/** DELETE /t/<table code>/order `{ order_id }`: take back this phone's own order while it still waits for the waiter. */
export async function DELETE(request: Request, { params }: Ctx) {
  const { token } = await params;
  if (!isTableCode(token)) return refuse(404, GONE);
  if (!sameOrigin(request, true)) return refuse(403, NOT_HERE);
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const input = Cancel.safeParse(body.value);
  if (!input.success) return refuse(400, UNCLEAR);

  const { device } = await guestDevice();
  try {
    await cancel(token, device, input.data.order_id);
    return reply({ ok: true });
  } catch (e) {
    return failed(e, 'cancel', [token, device]);
  }
}
