import { after } from 'next/server';
import { insertOnce } from '../../../../lib/db';
import { parseEnvelope, verifySlackRequest } from '../../../../lib/slack';
import { acknowledgeSlackMessage } from '../../../../lib/phase0';

export const runtime = 'nodejs';

/** Slack wants an answer within 3 seconds: check the signature, store the event id once, answer, then do the work. */
export async function POST(req: Request): Promise<Response> {
  const secret = process.env.SLACK_SIGNING_SECRET?.trim();
  if (!secret) return new Response('Slack isn’t set up on this server.', { status: 503 });
  const raw = await req.text();
  const check = await verifySlackRequest({
    signingSecret: secret,
    timestamp: req.headers.get('x-slack-request-timestamp'),
    signature: req.headers.get('x-slack-signature'),
    rawBody: raw,
  });
  if (!check.ok) return new Response(check.reason, { status: 401 });
  const envelope = parseEnvelope(raw);
  if (envelope.kind === 'challenge') return Response.json({ challenge: envelope.challenge });
  if (envelope.kind === 'ignore') return new Response('ignored');
  const first = await insertOnce('slack_events', { event_id: envelope.eventId, payload: envelope.body });
  if (!first) return new Response('already handled'); // Slack resent it: counted once
  after(() => acknowledgeSlackMessage(envelope.eventId, envelope.event));
  return new Response('ok');
}
