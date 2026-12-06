import { env } from '../../../../lib/env';
import { insertOnce } from '../../../../lib/db';
import { bearerOk } from '../../../../lib/inbound';
import { postMessage } from '../../../../lib/slack';
import { istTime } from '../../../../lib/phase0';
import { morning, sendOutbox, slackConfig } from '../../../../server/slack';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Scheduled jobs (vercel.json), each needing the cron secret:
 * - ping: the daily connection check, noted in the database and, when Slack is set up, posted to the alert channel;
 * - morning: 7:00 India time, the payments due and the owner's summary in Slack, then anything still queued;
 * - slack: sends whatever alerts are still queued.
 * Without Slack the jobs still run and simply post nothing.
 */
export async function GET(req: Request, ctx: { params: Promise<{ job: string }> }): Promise<Response> {
  if (!bearerOk(req.headers.get('authorization'), env('CRON_SECRET'))) return new Response('unauthorised', { status: 401 });
  const { job } = await ctx.params;
  if (job === 'ping') {
    await insertOnce('connection_tests', { source: 'cron', note: 'ping' });
    const token = process.env.SLACK_BOT_TOKEN?.trim(), channel = process.env.KI_ALERT_CHANNEL?.trim();
    if (token && channel) await postMessage(token, channel, `Scheduled check fired at ${istTime()} India time ✓`);
    return Response.json({ ok: true, slack: !!(token && channel) });
  }
  if (job === 'morning') return Response.json({ ok: true, slack: slackConfig().ready, ...(await morning()) });
  if (job === 'slack') return Response.json({ ok: true, ...(await sendOutbox()) });
  return new Response('unknown job', { status: 404 });
}
