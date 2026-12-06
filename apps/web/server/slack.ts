import { formatRupees } from '@ki/core';
import { PRODUCT_NAME } from '@/lib/brand';
import { postBlocks, slackUserByEmail } from '../lib/slack';
import { clock, longDate, plainName } from '../components/ki/format';
import { rpc, select } from './db';
import { today as businessToday } from './dates';
import { dueAlerts } from './notifications';
import { closeState } from './close';
import { waiting } from './waiting';

// Slack: the app's alerts in the team's channels. Three channels, by who may read them: the owner's own (private), the
// managers' (the owner, the GM, the accountant) and the whole team's. An alert goes to the channel that fits everyone it
// was for, so nothing reaches a channel that the people told couldn't already see. Without a token or channels, every
// step here does nothing.

type Audience = 'owner' | 'managers' | 'team';
interface Outbox { id: number; outlet_id: string; kind: string; title: string; body: string | null; link: string | null; recipients: string[]; audience: Audience }
interface Person { id: string; display_name: string; email: string | null; slack_user_id: string | null }

export function slackConfig() {
  const token = process.env.SLACK_BOT_TOKEN?.trim() || null;
  const channels: Record<Audience, string | null> = {
    owner: process.env.SLACK_CHANNEL_OWNER?.trim() || null,
    managers: process.env.SLACK_CHANNEL_MANAGERS?.trim() || null,
    team: process.env.SLACK_CHANNEL_TEAM?.trim() || null,
  };
  return { token, channels, ready: !!token && Object.values(channels).some(Boolean) };
}

const appLink = (path: string | null) => {
  const base = process.env.KI_APP_URL?.trim().replace(/\/$/, '');
  return base && path ? `${base}${path}` : null;
};
const blocksFor = (lines: string[], link: string | null) => [
  { type: 'section', text: { type: 'mrkdwn', text: lines.filter(Boolean).join('\n') } },
  ...(link ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: `Open in ${PRODUCT_NAME}` }, url: link }] }] : []),
];

/** Mentions for the people an alert was for: their Slack accounts, found by email once and remembered; else their names. */
async function mentions(token: string, ids: string[], cache: Map<string, string>) {
  const missing = ids.filter((id) => !cache.has(id));
  if (missing.length) {
    const people = await select<Person>('service', `people?select=id,display_name,email,slack_user_id&id=in.(${missing.join(',')})`);
    for (const p of people) {
      let slack = p.slack_user_id;
      if (!slack && p.email) {
        slack = await slackUserByEmail(token, p.email).catch(() => null);
        if (slack) await rpc('service', 'link_slack_user', { p_person: p.id, p_slack: slack }).catch(() => undefined);
      }
      cache.set(p.id, slack ? `<@${slack}>` : plainName(p.display_name));
    }
  }
  return ids.map((id) => cache.get(id)).filter(Boolean).join(', ');
}

/** Sends what's waiting in the outbox. Each alert is claimed first, so it posts once even with two senders at work. */
export async function sendOutbox(): Promise<{ posted: number; skipped: number; failed: number }> {
  const { token, channels, ready } = slackConfig();
  const tally = { posted: 0, skipped: 0, failed: 0 };
  if (!ready || !token) return tally;
  const outlets = new Map<string, string>();
  const people = new Map<string, string>();
  for (let round = 0; round < 10; round++) {
    const batch = await rpc<Outbox[]>('service', 'claim_slack_outbox', { p_limit: 25 });
    if (!batch.length) break;
    for (const a of batch) {
      const channel = channels[a.audience];
      if (!channel) { // never a wider channel than the alert allows
        await rpc('service', 'finish_slack_outbox', { p_id: a.id, p_ok: true, p_error: null });
        tally.skipped++;
        continue;
      }
      try {
        if (!outlets.has(a.outlet_id)) {
          const [o] = await select<{ name: string }>('service', `outlets?select=name&id=eq.${a.outlet_id}`);
          outlets.set(a.outlet_id, o?.name ?? PRODUCT_NAME);
        }
        const who = await mentions(token, a.recipients, people);
        await postBlocks(token, channel, `${outlets.get(a.outlet_id)}: ${a.title}`,
          blocksFor([`*${outlets.get(a.outlet_id)}*`, `*${a.title}*`, a.body ?? '', who ? `For ${who}` : ''], appLink(a.link)));
        await rpc('service', 'finish_slack_outbox', { p_id: a.id, p_ok: true, p_error: null });
        tally.posted++;
      } catch (e) {
        await rpc('service', 'finish_slack_outbox', { p_id: a.id, p_ok: false, p_error: (e as Error).message }).catch(() => undefined);
        tally.failed++;
      }
    }
  }
  return tally;
}

const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * 7:00 India time, for each outlet of an active business that has Slack switched on: the supplier bills due
 * tomorrow, today or overdue, to the managers' channel; and the owner's morning summary (last night's close, and what
 * waits for them) to their own channel. Then anything still queued.
 */
export async function morning(): Promise<{ posted: number }> {
  const { token, channels, ready } = slackConfig();
  if (!ready || !token) return { posted: 0 };
  let posted = 0;
  const today = businessToday(), last = plusDays(today, -1);
  // Only businesses that are active and have switched Slack on (the private column, readable with the server key).
  const businesses = await select<{ id: string }>('service', 'businesses?select=id&status=eq.active&slack_enabled=is.true');
  if (!businesses.length) return { posted: (await sendOutbox()).posted };
  const outlets = await select<{ id: string; name: string }>('service', `outlets?select=id,name&business_id=in.(${businesses.map((b) => b.id).join(',')})&order=name`);
  if (!outlets.length) return { posted: (await sendOutbox()).posted };
  // Only the owners of these outlets, so a long list of memberships elsewhere on the platform can't page one out.
  const owners = await select<{ outlet_id: string; person_id: string; active_from: string; active_to: string | null; ended_at: string | null }>('service',
    `memberships?select=outlet_id,person_id,active_from,active_to,ended_at&role=eq.owner&outlet_id=in.(${outlets.map((o) => o.id).join(',')})`);
  for (const o of outlets) {
    const owner = owners.find((m) => m.outlet_id === o.id && m.active_from <= today && (m.active_to === null || m.active_to >= today) && (m.ended_at === null || Date.parse(m.ended_at) > Date.now()));
    if (!owner) continue;

    if (channels.managers) {
      const due = await dueAlerts(owner.person_id, o.id);
      if (due.length) {
        const when = { overdue: 'Overdue', today: 'Due today', tomorrow: 'Due tomorrow' } as const;
        const lines = due.map((d) => `• ${when[d.when]}: ${d.supplier}${d.invoiceNo ? ` ${d.invoiceNo}` : ''}, ${formatRupees(d.outstanding)}${d.when === 'overdue' ? ` (was due ${longDate(d.dueDate)})` : ''}`);
        const total = due.reduce((t, d) => t + d.outstanding, 0);
        await postBlocks(token, channels.managers, `${o.name}: payments due, ${formatRupees(total)}`,
          blocksFor([`*${o.name}*`, `*Payments due: ${formatRupees(total)}*`, ...lines], appLink('/payments')));
        posted++;
      }
    }

    if (channels.owner) {
      const [day, w] = await Promise.all([closeState(owner.person_id, o.id, last), waiting(owner.person_id, o.id, true, true, true)]);
      const r = day.report;
      const night = day.close?.closed_at
        ? [`closed at ${clock(day.close.closed_at)}`,
          r ? `net sales ${formatRupees(r.gross_kobo - r.discounts_kobo)}${r.covers ? ` from ${count(r.covers, 'cover')}` : ''}` : '',
          day.difference === null ? '' : day.difference === 0 ? 'cash exact' : `cash ${formatRupees(Math.abs(day.difference))} ${day.difference < 0 ? 'short' : 'over'}`]
          .filter(Boolean).join(', ')
        : r ? 'the sales report is in, but the day isn’t closed yet' : 'not closed';
      const items = [
        w.bills.length ? count(w.bills.length, 'bill') : '', w.orders.length ? count(w.orders.length, 'order') : '',
        w.requests.length ? count(w.requests.length, 'request') : '', w.suppliers.length ? count(w.suppliers.length, 'new supplier') : '',
        w.costs.length ? count(w.costs.length, 'cost') : '', w.adjustments.length ? count(w.adjustments.length, 'adjustment') : '',
      ].filter(Boolean);
      await postBlocks(token, channels.owner, `${o.name}: good morning`, blocksFor([
        `*${o.name}*`,
        `*Last night, ${longDate(last)}:* ${night}.`,
        items.length ? `*Waiting for you:* ${items.join(', ')}.` : 'Nothing is waiting for you.',
        w.due.length ? `Supplier payments due by tomorrow: ${count(w.due.length, 'bill')}.` : '',
      ], appLink('/today')));
      posted++;
    }
  }
  const rest = await sendOutbox();
  return { posted: posted + rest.posted };
}
