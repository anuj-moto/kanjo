import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { slackDirectory, slackPosts } from '../support/setup';
import { as, settle } from '../support/next';
import { psql } from '../support/stack';
import { sqlText, world, type World } from '../support/world';
import { plain } from '../support/names';
import { today } from '../support/views';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { proposeSupplier } from '@/app/(app)/suppliers/actions';
import { decideOrder, placeOrders, sentToSupplier } from '@/app/(app)/orders/actions';
import { GET as cron } from '@/app/api/cron/[job]/route';
import { morning, sendOutbox } from '@/server/slack';
import { select } from '@/server/db';

// Slack: the app's alerts go to the team's channels, each to the one that fits everyone it was for, posted once, with
// the people it's for mentioned and a button back to the screen; and at 7:00 the payments due and the owner's summary.
// Only a business that has Slack switched on is posted for. This scenario's business has it on; tenancy.test.ts has one
// with it off, for which no alert is queued and the 7:00 job posts nothing. (Slack itself is caught in
// test/support/setup.ts; nothing is really posted.)

readerOffInThisFile();
const CHANNELS = { SLACK_CHANNEL_OWNER: 'C_OWNER', SLACK_CHANNEL_MANAGERS: 'C_MANAGERS', SLACK_CHANNEL_TEAM: 'C_TEAM', KI_APP_URL: 'https://kanjo.test' };
let w: World;
let ownerEmail: string;
let ownerSlack: string;
beforeAll(() => {
  Object.assign(process.env, CHANNELS);
  w = world('Slack');
  // The owner's Slack account is found by their email.
  ownerEmail = `vikram.${w.outlet.slice(0, 6)}@kanjo.test`;
  ownerSlack = `U_VIKRAM_${w.outlet.slice(0, 4)}`;
  psql(`update public.people set email = ${sqlText(ownerEmail)} where id = ${sqlText(w.people.owner.id)};`);
  slackDirectory.set(ownerEmail, ownerSlack);
});
afterAll(() => { for (const k of Object.keys(CHANNELS)) delete process.env[k]; });

type Block = { type: string; text?: { text: string }; elements?: { url: string; text?: { text: string } }[] };
const ours = (channel: string, title: RegExp) => slackPosts.filter((p) => p.method === 'chat.postMessage' && p.body.channel === channel
  && String(p.body.text).startsWith(w.name) && title.test(JSON.stringify(p.body.blocks)));
const words = (p: { body: Record<string, unknown> }) => (p.body.blocks as Block[]).map((b) => b.text?.text ?? '').join('\n');
const buttonOf = (p: { body: Record<string, unknown> }) => (p.body.blocks as Block[]).find((b) => b.type === 'actions')?.elements?.[0];
const button = (p: { body: Record<string, unknown> }) => buttonOf(p)?.url;

describe('Slack alerts', () => {
  it("an alert for the owner alone goes to the owner's own channel, mentioning them once their Slack account is found by email, with a button back to the screen", async () => {
    await as(w.people.gm);
    await proposeSupplier({ name: `Bandra Ice ${w.outlet.slice(0, 4)}`, phone: '', contact: '', supplies: 'Ice', terms: '0' });
    await settle();
    const [post] = ours('C_OWNER', /supplier/i);
    expect(post).toBeDefined();
    expect(words(post!)).toContain(`*${w.name}*`);
    expect(words(post!)).toContain(`For <@${ownerSlack}>`);
    expect(button(post!)).toMatch(/^https:\/\/kanjo\.test\//);
    expect(buttonOf(post!)?.text?.text).toBe('Open in Kanjō');
    // And they're remembered for next time.
    const [owner] = await select<{ slack_user_id: string | null }>('service', `people?select=slack_user_id&id=eq.${w.people.owner.id}`);
    expect(owner!.slack_user_id).toBe(ownerSlack);
  });

  it("an alert for the GM goes to the managers' channel, naming the GM without their role, and to no other channel", async () => {
    await as(w.people.chef);
    await placeOrders({ forDate: today(), requestId: null, note: '', groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Tomatoes (crate)', qty: '10' }] }] });
    await settle();
    const posts = slackPosts.filter((p) => String(p.body.text).startsWith(w.name) && /order/i.test(String(p.body.text)));
    expect(posts.map((p) => p.body.channel)).toEqual(['C_MANAGERS']);
    expect(words(posts[0]!)).toContain(`For ${plain(w.people.gm)}`); // she has no Slack account found, so her name: "Kavita (GM)" → "Kavita"
  });

  it("an alert that's for staff too goes to the team's channel", async () => {
    await as(w.people.chef);
    const o = await placeOrders({ forDate: today(), requestId: null, note: '', groups: [{ supplierId: w.suppliers.fish, items: [{ item: 'Pomfret (kg)', qty: '4' }] }] });
    const id = o.kind === 'sent' ? o.orders[0]!.id : 0;
    await as(w.people.gm);
    await decideOrder(id, { action: 'approve', items: null, standing: null, note: '' });
    await sentToSupplier(id, null, '');
    await settle();
    expect(ours('C_TEAM', /confirmed|sent/i).length).toBeGreaterThan(0);
  });

  it('each alert posts once, even when two sends run at the same time', async () => {
    await as(w.people.gm);
    const name = `Powai Gas ${w.outlet.slice(0, 4)}`;
    // Queued without sending: straight into the outbox, the way an alert waits when no request is around to send it.
    psql(`select public.notify(${sqlText(w.outlet)}, '{owner}', null, 'supplier', ${sqlText(`New supplier waiting: ${name}`)}, null, '/suppliers', null);`);
    await Promise.all([sendOutbox(), sendOutbox()]);
    expect(ours('C_OWNER', new RegExp(name))).toHaveLength(1);
  });

  it("an alert whose channel isn't set up is posted nowhere else", async () => {
    delete process.env.SLACK_CHANNEL_OWNER;
    try {
      psql(`select public.notify(${sqlText(w.outlet)}, '{owner}', null, 'test', 'Only for the owner, quietly', null, null, null);`);
      await sendOutbox();
      expect(slackPosts.some((p) => JSON.stringify(p.body).includes('Only for the owner, quietly'))).toBe(false);
    } finally { process.env.SLACK_CHANNEL_OWNER = 'C_OWNER'; }
  });
});

describe('The 7:00 job', () => {
  it("the managers' channel gets the payments due, and the owner's channel their summary of last night and what waits for them", async () => {
    psql(`update public.suppliers set payment_terms_days = 1 where id = ${sqlText(w.suppliers.veg)};`);
    await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.veg, lines: [['Onions (bag)', 5, 1600]] });
    const env = process.env as Record<string, string>;
    const res = await cron(new Request('http://localhost:3000/api/cron/morning', { headers: { authorization: `Bearer ${env.CRON_SECRET}` } }), { params: Promise.resolve({ job: 'morning' }) });
    expect(await res.json()).toMatchObject({ ok: true, slack: true });
    const [due] = ours('C_MANAGERS', /Payments due/);
    expect(words(due!)).toMatch(/Due tomorrow: .*₹8,000/);
    expect(words(due!)).toContain('*Payments due: ₹8,000*');
    expect(button(due!)).toBe('https://kanjo.test/payments');
    const [summary] = ours('C_OWNER', /Last night/);
    expect(words(summary!)).toMatch(/\*Last night, [^*]+:\* not closed\./);
    expect(words(summary!)).toMatch(/\*Waiting for you:\* .*new supplier/);
  }, 120_000); // every test business with Slack on gets its morning, so give it as long as tenancy's

  it('without Slack set up, the 7:00 job runs and posts nothing', async () => {
    const token = process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_BOT_TOKEN;
    try {
      const before = slackPosts.length;
      expect(await morning()).toEqual({ posted: 0 });
      expect(slackPosts.length).toBe(before);
    } finally { process.env.SLACK_BOT_TOKEN = token; }
  });
});
