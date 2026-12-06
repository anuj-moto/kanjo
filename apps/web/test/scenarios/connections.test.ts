import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLAUDE_CONNECTED, SLACK_TEAM, slackPosts } from '../support/setup';
import { as, settle } from '../support/next';
import { world, type World } from '../support/world';
import { told, today } from '../support/views';
import { textPdf } from '../support/pdf';
import { hmacSha256Hex } from '@/lib/crypto';
import { saveOutletAction } from '@/app/actions';
import { GET as health } from '@/app/api/health/route';
import { POST as inboundPos } from '@/app/api/inbound/pos/route';
import { POST as slackEvents } from '@/app/api/slack/events/route';
import { GET as cron } from '@/app/api/cron/[job]/route';
import { GET as check } from '@/app/api/check/route';
import { emailedReport } from '@/server/pos-email';
import { select } from '@/server/db';

// The connections from outside: the POS day-end report by email (Postmark), Slack's events, the daily scheduled check,
// and the health and connection-check addresses. Slack and Anthropic are never really called (test/support/setup.ts).

let w: World;
let tag: string;
beforeAll(async () => {
  w = world('Connections');
  tag = `POS CONNECT ${w.outlet.slice(0, 6).toUpperCase()}`;
  await as(w.people.owner);
  const fd = new FormData(); fd.set('posTag', tag);
  const r = await saveOutletAction(null, fd);
  if (!r.ok) throw new Error(r.message);
});

const env = process.env as Record<string, string>;
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const email = (mail: Record<string, unknown>, auth = basic(env.POSTMARK_INBOUND_USER!, env.POSTMARK_INBOUND_PASSWORD!)) =>
  inboundPos(new Request('http://localhost:3000/api/inbound/pos', { method: 'POST', headers: { authorization: auth }, body: JSON.stringify(mail) }));
const report = (lines: string[]) => lines.join('\n');
async function slack(body: object, o: { sign?: boolean; ageSeconds?: number } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000) - (o.ageSeconds ?? 0));
  const signature = `v0=${await hmacSha256Hex(o.sign === false ? 'wrong-secret' : env.SLACK_SIGNING_SECRET ?? 'not-set', `v0:${ts}:${raw}`)}`;
  return slackEvents(new Request('http://localhost:3000/api/slack/events', { method: 'POST', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': signature }, body: raw }));
}

describe('The POS report by email', () => {
  it('only the POS address, with the right password, gets in', async () => {
    const mail = { From: 'reports@pos.test', Subject: `Day end report ${randomUUID().slice(0, 6)}`, TextBody: tag };
    expect((await email(mail, basic('postmark', 'wrong'))).status).toBe(401);
    expect(await (await email({ ...mail, From: 'stranger@example.com' })).text()).toBe('ignored: sender not on the list');
  });

  it("a PDF report carrying the outlet's POS name lands on that outlet's Close the day for today, read, and the GM and the owner are told", async () => {
    const pdf = textPdf([tag, 'Gross Sales 1,65,000.00', 'Discounts 3,300.00', 'Card 52,200.00', 'Cash 31,500.00', 'UPI 78,000.00']);
    const mail = { From: 'Day End <reports@pos.test>', Subject: 'Day end report', TextBody: 'See attached.',
      Attachments: [{ Name: 'day-end-report.pdf', ContentType: 'application/pdf', Content: pdf.toString('base64'), ContentLength: pdf.length }] };
    expect(await (await email(mail)).text()).toBe('stored and filed');
    const waiting = await emailedReport(w.people.gm.id, w.outlet, today());
    expect(waiting).toMatchObject({ file_name: 'day-end-report.pdf', file: { mime: 'application/pdf' } });
    expect(waiting!.raw_text).toContain('Gross Sales 1,65,000.00');
    expect(await told(w, 'gm', /POS report came by email/)).toBe(true);
    expect(await told(w, 'owner', /POS report came by email/)).toBe(true);
    // Postmark resending it changes nothing.
    expect(await (await email(mail)).text()).toBe('already stored');
  });

  it("a report in the email's own text, with no attachment, is read from the text", async () => {
    const body = report([`Outlet: ${tag.toLowerCase()}`, 'Gross Sales 1,10,000.00', 'Card 1,00,000.00', 'Cash 10,000.00']);
    expect(await (await email({ From: 'reports@pos.test', Subject: `Day end ${randomUUID().slice(0, 4)}`, TextBody: body })).text()).toBe('stored and filed');
    expect((await emailedReport(w.people.owner.id, w.outlet, today()))?.raw_text).toContain('Gross Sales 1,10,000.00');
  });

  it('a report that names no outlet is kept but told to nobody, since more than one business takes reports by email; the audit log notes it', async () => {
    // This business and the local seed's both take the report by email, so an unnamed report could be anyone's.
    const subject = `Mystery ${randomUUID().slice(0, 6)}`;
    expect(await (await email({ From: 'reports@pos.test', Subject: subject, TextBody: 'Gross Sales 1,000.00' })).text()).toBe('stored: no outlet named on it');
    expect(await told(w, 'owner', /for no outlet/)).toBe(false);
    expect(await told(w, 'gm', /for no outlet/)).toBe(false);
    const [kept] = await select<{ id: number; outlet_id: string | null }>('service', `pos_emails?select=id,outlet_id&subject=eq.${encodeURIComponent(subject)}`);
    expect(kept).toMatchObject({ outlet_id: null });
    expect(await select('service', `notifications?select=id&body=like.${encodeURIComponent(`${subject}*`)}`)).toEqual([]);
    const noted = await select<{ actor: string | null; detail: { pos_email: number; subject: string; matches: number; businesses: number } }>('service',
      `audit_log?select=actor,detail&action=eq.pos_email_unmatched&detail->>pos_email=eq.${kept!.id}`);
    expect(noted).toHaveLength(1);
    expect(noted[0]).toMatchObject({ actor: null, detail: { pos_email: kept!.id, subject, matches: 0 } });
    expect(noted[0]!.detail.businesses).toBeGreaterThanOrEqual(2);
  });

  it("a receiver doesn't see emailed reports", async () => {
    expect(await emailedReport(w.people.receiver.id, w.outlet, today())).toBeNull();
  });
});

describe('Slack, the daily check and the check page', () => {
  it('the health address answers', async () => {
    expect(await (await health()).json()).toMatchObject({ ok: true });
  });

  it("Slack's address check is answered only when Slack signed it, and old requests are refused", async () => {
    expect(await (await slack({ type: 'url_verification', challenge: 'abc123' })).json()).toEqual({ challenge: 'abc123' });
    expect((await slack({ type: 'url_verification', challenge: 'abc123' }, { sign: false })).status).toBe(401);
    expect((await slack({ type: 'url_verification', challenge: 'abc123' }, { ageSeconds: 600 })).status).toBe(401);
  });

  it('a message in the test channel is stored once and answered in its thread; a resend is ignored; other channels get no reply', async () => {
    const eventId = `Ev${randomUUID().slice(0, 8)}`;
    const event = { type: 'event_callback', event_id: eventId, event: { type: 'message', user: 'U_RECV', channel: 'C_TEST', channel_type: 'channel', ts: '1793000000.0001', text: 'test' } };
    const before = slackPosts.length;
    expect(await (await slack(event)).text()).toBe('ok');
    await settle();
    expect(slackPosts.slice(before)).toEqual([expect.objectContaining({ method: 'chat.postMessage', body: expect.objectContaining({ channel: 'C_TEST', thread_ts: '1793000000.0001' }) })]);
    expect(await (await slack(event)).text()).toBe('already handled');
    const elsewhere = { ...event, event_id: `${eventId}b`, event: { ...event.event, channel: 'C_GENERAL' } };
    expect(await (await slack(elsewhere)).text()).toBe('ok');
    await settle();
    expect(slackPosts.slice(before)).toHaveLength(1);
  });

  it("with Slack not set up, its address says so instead of failing", async () => {
    const secret = env.SLACK_SIGNING_SECRET;
    delete process.env.SLACK_SIGNING_SECRET;
    try { expect((await slack({ type: 'url_verification', challenge: 'x' })).status).toBe(503); }
    finally { process.env.SLACK_SIGNING_SECRET = secret; }
  });

  it('the daily scheduled check runs only with the cron secret, posts to the alert channel in India time, and still runs without Slack', async () => {
    const run = (job: string, auth?: string) => cron(new Request(`http://localhost:3000/api/cron/${job}`, { headers: auth ? { authorization: auth } : {} }), { params: Promise.resolve({ job }) });
    expect((await run('ping')).status).toBe(401);
    expect((await run('nope', `Bearer ${env.CRON_SECRET}`)).status).toBe(404);
    const before = slackPosts.length;
    expect(await (await run('ping', `Bearer ${env.CRON_SECRET}`)).json()).toEqual({ ok: true, slack: true });
    expect(slackPosts.slice(before)).toEqual([expect.objectContaining({ body: expect.objectContaining({ channel: 'C_ALERT', text: expect.stringMatching(/Scheduled check fired at .+ India time/) }) })]);
    const token = env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_BOT_TOKEN;
    try { expect(await (await run('ping', `Bearer ${env.CRON_SECRET}`)).json()).toEqual({ ok: true, slack: false }); }
    finally { process.env.SLACK_BOT_TOKEN = token; }
    expect(await select('service', 'connection_tests?select=id&source=eq.cron')).not.toHaveLength(0);
  });

  it('the connection-check address needs the admin token, then reports the database, Claude and Slack', async () => {
    expect((await check(new Request('http://localhost:3000/api/check?token=wrong'))).status).toBe(401);
    const r = await check(new Request(`http://localhost:3000/api/check?token=${env.KI_ADMIN_TOKEN}`));
    expect(await r.json()).toEqual({ database: 'ok', claude: CLAUDE_CONNECTED, slack: `ok (${SLACK_TEAM})` });
  });
});
