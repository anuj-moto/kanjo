import { env } from '../../../../lib/env';
import { insertOnce } from '../../../../lib/db';
import { bearerOk } from '../../../../lib/inbound';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Scheduled jobs (vercel.json), each needing the cron secret:
 * - ping: the daily connection check, noted in the database.
 */
export async function GET(req: Request, ctx: { params: Promise<{ job: string }> }): Promise<Response> {
  if (!bearerOk(req.headers.get('authorization'), env('CRON_SECRET'))) return new Response('unauthorised', { status: 401 });
  const { job } = await ctx.params;
  if (job === 'ping') {
    await insertOnce('connection_tests', { source: 'cron', note: 'ping' });
    return Response.json({ ok: true });
  }
  return new Response('unknown job', { status: 404 });
}
