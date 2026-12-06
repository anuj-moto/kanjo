import { hmacSha256Hex, safeEqual } from './crypto';

export type Verdict = { ok: true } | { ok: false; reason: string };

/** Every request must carry Slack's signature over the exact body, and be under 5 minutes old. */
export async function verifySlackRequest(o: { signingSecret: string; timestamp: string | null; signature: string | null; rawBody: string; nowSeconds?: number }): Promise<Verdict> {
  if (!o.timestamp || !o.signature) return { ok: false, reason: 'missing Slack signature headers' };
  const ts = Number(o.timestamp);
  const now = o.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(ts) || Math.abs(now - ts) > 300) return { ok: false, reason: 'request too old (possible replay)' };
  const expected = 'v0=' + (await hmacSha256Hex(o.signingSecret, `v0:${o.timestamp}:${o.rawBody}`));
  return safeEqual(expected, o.signature) ? { ok: true } : { ok: false, reason: 'signature does not match' };
}

export interface SlackMessageEvent {
  type: string; subtype?: string; bot_id?: string; user?: string; channel?: string; channel_type?: string; text?: string; ts?: string; thread_ts?: string;
}
export type Envelope =
  | { kind: 'challenge'; challenge: string }
  | { kind: 'event'; eventId: string; event: SlackMessageEvent; body: unknown }
  | { kind: 'ignore' };

export function parseEnvelope(raw: string): Envelope {
  let body: any;
  try { body = JSON.parse(raw); } catch { return { kind: 'ignore' }; }
  if (body?.type === 'url_verification' && typeof body.challenge === 'string') return { kind: 'challenge', challenge: body.challenge };
  if (body?.type === 'event_callback' && typeof body.event_id === 'string' && body.event) return { kind: 'event', eventId: body.event_id, event: body.event, body };
  return { kind: 'ignore' };
}

/** Phase 0: reply only to people (never bots, edits or deletions) in the test channels or a DM. */
export function shouldAcknowledge(e: SlackMessageEvent, testChannels: readonly string[]): boolean {
  if (e.type !== 'message' || e.subtype || e.bot_id || !e.user || !e.channel || !e.ts) return false;
  return e.channel_type === 'im' || testChannels.includes(e.channel);
}

export async function postMessage(token: string, channel: string, text: string, threadTs?: string): Promise<void> {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) }),
  });
  const out = (await res.json()) as { ok: boolean; error?: string };
  if (!out.ok) throw new Error(`Slack chat.postMessage failed: ${out.error ?? res.status}`);
}

export async function slackAuthTest(token: string): Promise<{ ok: boolean; team?: string; error?: string }> {
  const res = await fetch('https://slack.com/api/auth.test', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  return (await res.json()) as { ok: boolean; team?: string; error?: string };
}

/** A message with Block Kit layout; `text` is what notifications and screen readers show. */
export async function postBlocks(token: string, channel: string, text: string, blocks: unknown[]): Promise<void> {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel, text, blocks, unfurl_links: false }),
  });
  const out = (await res.json()) as { ok: boolean; error?: string };
  if (!out.ok) throw new Error(`Slack chat.postMessage failed: ${out.error ?? res.status}`);
}

/** The Slack member with this email, if the workspace has one (needs the users:read.email permission). */
export async function slackUserByEmail(token: string, email: string): Promise<string | null> {
  const res = await fetch(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`, { headers: { Authorization: `Bearer ${token}` } });
  const out = (await res.json()) as { ok: boolean; user?: { id: string } };
  return out.ok && out.user ? out.user.id : null;
}
