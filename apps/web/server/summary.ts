import { addDays, digestText, type DayDigest } from '@kanjo/core';
import { PRODUCT_NAME } from '@/lib/brand';
import { emailOn, sendEmail } from '@/lib/email';
import { today, withinDates } from './dates';
import { rpc, select } from './db';

// The owner's morning summary: after the 11:00 lock, yesterday at each outlet in a few lines. Kept once per outlet and
// day, sent to the owner in the app, and by email when outbound email is set up. A rerun finds it there and sends nothing.

type Line = { account_code: string; debit_kobo: number; credit_kobo: number };
const debit = (ls: Line[], ...codes: string[]) =>
  ls.filter((l) => codes.includes(l.account_code)).reduce((t, l) => t + l.debit_kobo - l.credit_kobo, 0);
const credit = (ls: Line[], ...codes: string[]) => -debit(ls, ...codes);

/** One outlet's day, from the books and what still waits. */
export async function dayDigest(outletId: string, outletName: string, date: string): Promise<DayDigest> {
  const [es, [close], voids, requests, orders, costs, adjustments, bills, differences] = await Promise.all([
    select<{ entry_type: string; journal_lines: Line[] }>(
      'service',
      `journal_entries?select=entry_type,journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${outletId}&or=(and(business_date.eq.${date},linked_business_date.is.null),linked_business_date.eq.${date})`,
    ),
    select<{ closed_at: string | null; pos_reports: { covers: number | null } | null }>(
      'service',
      `day_closes?select=closed_at,pos_reports(covers)&outlet_id=eq.${outletId}&business_date=eq.${date}`,
    ),
    rpc<{ kind: string; status: string }[]>('service', 'day_void_list', { p_outlet: outletId, p_date: date }),
    select<{ id: number }>('service', `requests?select=id&outlet_id=eq.${outletId}&status=in.(submitted,escalated)`),
    select<{ id: number }>('service', `orders?select=id&outlet_id=eq.${outletId}&status=in.(submitted,escalated)`),
    select<{ id: number }>('service', `costs?select=id&outlet_id=eq.${outletId}&status=eq.proposed`),
    select<{ id: number }>('service', `adjustment_requests?select=id&outlet_id=eq.${outletId}&status=eq.proposed`),
    select<{ id: number }>('service', `exceptions?select=id&outlet_id=eq.${outletId}&status=eq.open`),
    select<{ id: number }>('service', `reconciliation_items?select=id&outlet_id=eq.${outletId}&status=eq.open`),
  ]);
  const of = (type: string) => es.filter((e) => e.entry_type === type).flatMap((e) => e.journal_lines);
  const s = of('sales'),
    counts = of('cash_count');
  const realVoids = voids.filter((x) => x.kind !== 'cancel');
  return {
    outlet: outletName,
    date,
    closed: !!close?.closed_at,
    sales: s.length
      ? {
          net: credit(s, '4000', '4900'),
          service: credit(s, '4100'),
          covers: close?.pos_reports?.covers ?? null,
          cash: debit(s, '1000'),
          card: debit(s, '1010'),
          upi: debit(s, '1015'),
          transfer: debit(s, '1020'),
          platforms: debit(s, '1110', '1120', '1130'),
          credit: debit(s, '1100'),
        }
      : null,
    cashDifference: counts.length ? credit(counts, '6900') : null,
    voids: {
      count: realVoids.length,
      waiting: realVoids.filter((x) => x.status === 'requested' || x.status === 'unexplained').length,
    },
    purchases: debit(of('purchase'), '5000'),
    costs: debit(of('cost'), ...['6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800']),
    waiting: {
      approvals: requests.length + orders.length + costs.length + adjustments.length,
      bills: bills.length,
      differences: differences.length,
    },
  };
}

/** The owners of an outlet who can still sign in, with an email address. */
async function ownerEmails(outletId: string): Promise<{ email: string; name: string }[]> {
  const rows = await select<{
    active_from: string;
    active_to: string | null;
    ended_at: string | null;
    people: { email: string | null; display_name: string } | null;
  }>(
    'service',
    `memberships?select=active_from,active_to,ended_at,people(email,display_name)&outlet_id=eq.${outletId}&role=eq.owner`,
  );
  return rows
    .filter((r) => withinDates(r) && r.people?.email)
    .map((r) => ({ email: r.people!.email!, name: r.people!.display_name }));
}

export interface SummaryRun {
  outlets: number;
  written: number;
  emailed: number;
  failed: string[];
}

/** Yesterday's summary for every outlet: written once, the owner told in the app, and emailed when that is on. */
export async function runDailySummaries(date = addDays(today(), -1), only?: string[]): Promise<SummaryRun> {
  const outlets = await select<{ id: string; name: string }>(
    'service',
    `outlets?select=id,name&order=name${only ? `&id=in.(${only.join(',')})` : ''}`,
  );
  const run: SummaryRun = { outlets: outlets.length, written: 0, emailed: 0, failed: [] };
  const app = process.env.KANJO_APP_URL?.replace(/\/$/, '');
  for (const o of outlets) {
    try {
      const d = await dayDigest(o.id, o.name, date);
      const t = digestText(d);
      const id = await rpc<number | null>('service', 'record_daily_summary', {
        p_outlet: o.id,
        p_date: date,
        p_title: t.title,
        p_body: t.body,
        p_figures: d,
      });
      if (id === null) continue; // already written: a rerun sends nothing again
      run.written++;
      if (!emailOn()) continue;
      let sent = 0;
      for (const to of await ownerEmails(o.id)) {
        const text = [
          ...t.lines,
          '',
          app ? `The day in ${PRODUCT_NAME}: ${app}/close?date=${date}` : `Open ${PRODUCT_NAME} for the day’s detail.`,
        ].join('\n');
        if (await sendEmail({ to: to.email, subject: t.title, text, tag: 'daily-summary' })) sent++;
      }
      if (sent) {
        run.emailed += sent;
        await rpc('service', 'summary_emailed', { p_id: id });
      }
    } catch (e) {
      run.failed.push(`${o.name}: ${(e as Error).message}`);
    }
  }
  return run;
}
