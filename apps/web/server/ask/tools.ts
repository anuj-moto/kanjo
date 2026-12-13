import type Anthropic from '@anthropic-ai/sdk';
import { dayHref, entriesHref } from '@/lib/links';
import { z } from 'zod';
import {
  ENTRY_TYPE_NAMES,
  dayName,
  addDays,
  basisPoints,
  daysBetween,
  formatRupees,
  HEAD_NAMES,
  perCover,
  rangeFor,
  taxesByHead,
} from '@kanjo/core';
import { matches } from '@/lib/search';
import { reconItems } from '@/server/accountant';
import { listAdjustments } from '@/server/adjustments';
import {
  dayFigures,
  dayStatus,
  ENTRY_LABEL,
  entries,
  entryAmount,
  personNames,
  supplierBalances,
} from '@/server/books';
import { dayNumbers, unsettledDays } from '@/server/close';
import { listCosts } from '@/server/costs';
import { openExceptions } from '@/server/exceptions';
import { insights, transactions } from '@/server/insights';
import { dueAlerts, unreadCount } from '@/server/notifications';
import { currentLines, listOrders, orderTotal, qtyText } from '@/server/orders';
import { dues } from '@/server/payments';
import { activity, peopleAt } from '@/server/people';
import { listRequests } from '@/server/requests';
import type { Outlet } from '@/server/session';
import { supplierDirectory } from '@/server/suppliers';
import { plainName, roleLabel } from '@/components/kanjo/format';

// What Ask Kanjō can look up. Every tool reads, none writes: the assistant can tell the owner about their books but never
// change them. Reads go through the same functions as their screens, as them, so row-level security still decides what comes
// back; the two read with the service key (people and activity) run only for an outlet they own. Results carry names,
// amounts, dates and statuses, never phone numbers, emails, PINs or photos.

// `business` is optional: the route passes `Viewer.business?.name`, which may be missing; the prompt then leaves it out.
export interface AskContext {
  me: string;
  outlet: Outlet;
  outlets: Outlet[];
  today: string;
  business?: string;
}

/** A lookup that can't be done as asked. The message goes back to Claude, which tells the owner or asks again. */
export class ToolError extends Error {}

const N = (k: number | null | undefined) => (k === null || k === undefined ? null : formatRupees(k));
const pct = (bp: number | null | undefined) => (bp === null || bp === undefined ? null : `${(bp / 100).toFixed(1)}%`);
const change = (bp: number | null) =>
  bp === null ? null : `${bp >= 0 ? 'up' : 'down'} ${(Math.abs(bp) / 100).toFixed(1)}%`;
const clip = (s: string | null | undefined, n = 160) => (!s ? (s ?? null) : s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** A long list as its first few rows and a count of the rest, so one busy corner can't crowd out the answer. */
const some = <T>(rows: T[], n = 15) =>
  rows.length > n ? { first: rows.slice(0, n), and_more: rows.length - n } : rows;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const outletField = z
  .string()
  .max(80)
  .optional()
  .describe('An outlet name, only when the owner asks about an outlet other than the one on their screen.');

/** The outlet a question is about: the one on screen unless they named another they own. */
function pick(ctx: AskContext, name?: string): Outlet {
  if (!name?.trim()) return ctx.outlet;
  const found = ctx.outlets.find((o) => matches(name, o.name));
  if (!found)
    throw new ToolError(`No outlet called "${name}". Your outlets: ${ctx.outlets.map((o) => o.name).join(', ')}.`);
  return found;
}

/** A period within the books: in order, not past today, and no longer than `max` days. */
function period(ctx: AskContext, from: string, to: string, max: number) {
  const end = to > ctx.today ? ctx.today : to;
  if (from > end) throw new ToolError(`The period starts (${from}) after it ends (${end}).`);
  if (daysBetween(from, end) > max)
    throw new ToolError(`That period is longer than ${max} days. Ask for a shorter one.`);
  return { from, to: end };
}

async function whatsWaiting(ctx: AskContext, i: { outlet?: string }) {
  const o = pick(ctx, i.outlet),
    me = ctx.me;
  const [open, orders, requests, sups, alerts, costs, adjustments, recon, unsettled, owed, unread] = await Promise.all([
    openExceptions(me, o.id),
    listOrders(me, o.id, '&status=in.(submitted,escalated)'),
    listRequests(me, o.id, '&status=in.(submitted,escalated)'),
    supplierDirectory(me, o.id),
    dueAlerts(me, o.id),
    listCosts(me, o.id),
    listAdjustments(me, o.id),
    reconItems(me, o.id),
    unsettledDays(me, o.id),
    dues(me, o.id),
    unreadCount(me, o.id),
  ]);
  const names = await personNames([
    ...open.map((x) => x.opened_by),
    ...orders.map((x) => x.created_by),
    ...requests.map((x) => x.created_by),
    ...costs.map((x) => x.proposed_by),
    ...adjustments.map((x) => x.proposed_by),
    ...sups.map((x) => x.requested_by),
  ]);
  const who = (id: string | null) => (id === me ? 'you' : plainName(names.get(id ?? '') ?? 'someone'));
  const supplier = new Map(sups.map((s) => [s.id, s.name]));
  const week = addDays(ctx.today, 7);
  const soon = owed.filter((d) => d.outstanding > 0 && d.due_date && d.due_date >= ctx.today && d.due_date <= week);
  return {
    outlet: o.name,
    today: ctx.today,
    bills_stopped_waiting_for_the_owner: some(
      open
        .filter((x) => x.assigned_role === 'owner')
        .map((x) => ({
          supplier:
            (x.documents.supplier_id && supplier.get(x.documents.supplier_id)) ||
            x.documents.printed_supplier ||
            'Unknown supplier',
          invoice: x.documents.invoice_no,
          amount: N(x.documents.amount_kobo),
          why: clip(x.reasons.join('; ')),
          sent_by: who(x.opened_by),
          since: x.opened_at.slice(0, 10),
        })),
    ),
    bills_stopped_with_the_gm: open.filter((x) => x.assigned_role === 'gm').length,
    orders_waiting_for_the_owner: some(
      orders
        .filter((x) => x.status === 'escalated')
        .map((x) => {
          const lines = currentLines(x),
            t = orderTotal(lines);
          return {
            supplier: x.suppliers?.name ?? 'Supplier',
            for: x.for_date,
            total: t.complete ? N(t.total) : 'not fully priced',
            items: clip(lines.map((l) => `${l.item} ${qtyText(l.qty_milli)}`).join(', ')),
            asked_by: who(x.created_by),
          };
        }),
    ),
    orders_with_the_gm: orders.filter((x) => x.status === 'submitted').length,
    requests_waiting_for_the_owner: some(
      requests
        .filter((x) => x.status === 'escalated')
        .map((x) => ({
          what: clip(x.title, 100),
          estimate: N(x.estimate_kobo),
          needed_by: x.needed_by,
          asked_by: who(x.created_by),
        })),
    ),
    requests_with_the_gm: requests.filter((x) => x.status === 'submitted').length,
    new_suppliers_to_approve: some(
      sups
        .filter((s) => s.approval === 'pending')
        .map((s) => ({ name: s.name, supplies: s.supplies, proposed_by: who(s.requested_by) })),
    ),
    costs_to_approve: some(
      costs
        .filter((c) => c.status === 'proposed')
        .map((c) => ({
          what: clip(c.what, 100),
          amount: N(c.amount_kobo),
          day: c.business_date,
          proposed_by: who(c.proposed_by),
        })),
    ),
    adjustments_to_approve: some(
      adjustments
        .filter((a) => a.status === 'proposed')
        .map((a) => ({ reason: clip(a.reason, 100), proposed_by: who(a.proposed_by) })),
    ),
    payments_due: some(
      alerts.map((a) => ({
        supplier: a.supplier,
        invoice: a.invoiceNo,
        outstanding: N(a.outstanding),
        due: a.dueDate,
        when: a.when,
      })),
    ),
    due_in_the_next_7_days: { bills: soon.length, total: N(soon.reduce((t, d) => t + d.outstanding, 0)) },
    days_not_settled_by_the_bank: {
      days: unsettled.length,
      card_sales: N(unsettled.reduce((t, u) => t + u.card_kobo, 0)),
      upi_sales: N(unsettled.reduce((t, u) => t + u.upi_kobo, 0)),
      oldest: unsettled.map((u) => u.business_date).sort()[0] ?? null,
      latest: [...unsettled]
        .sort((a, b) => b.business_date.localeCompare(a.business_date))
        .slice(0, 5)
        .map((u) => ({ day: u.business_date, card_sales: N(u.card_kobo), upi_sales: N(u.upi_kobo) })),
    },
    reconciliation_differences_open: some(
      recon
        .filter((r) => r.status === 'open')
        .map((r) => ({ what: r.title, difference: N(r.difference_kobo), period_end: r.period_end })),
    ),
    unread_notifications: unread,
  };
}

async function dayAtOutlet(ctx: AskContext, i: { date?: string; outlet?: string }) {
  const o = pick(ctx, i.outlet),
    date = i.date ?? ctx.today;
  if (date > ctx.today) throw new ToolError(`${date} hasn't happened yet.`);
  const who = { personId: ctx.me };
  const [es, nums, status] = await Promise.all([
    entries(who, o.id, { date }),
    dayNumbers(ctx.me, o.id, date),
    dayStatus(who, o.id, date),
  ]);
  const f = dayFigures(es);
  const names = await personNames(es.map((e) => e.posted_by));
  const lines = es.filter((e) => e.entry_type === 'sales').flatMap((e) => e.journal_lines);
  const tax = taxesByHead(lines);
  const r = nums.report;
  return {
    outlet: o.name,
    date,
    state: status.state,
    sales: f.sales
      ? {
          net_sales: N(f.sales.net),
          service_charge: N(f.sales.service),
          discounts: N(f.sales.discounts),
          on_card: N(f.sales.card),
          by_upi: N(f.sales.upi),
          // A day closed before the tax split has its taxes in one figure (with any service charge in it).
          taxes: tax.unsplit
            ? { all_taxes_and_service_charge_before_the_split: N(tax.unsplit) }
            : { cgst: N(tax.cgst), sgst: N(tax.sgst), vat: N(tax.vat) },
          net_sales_per_cover: r?.covers ? N(perCover(f.sales.net, r.covers)) : null,
        }
      : 'no sales posted for this day yet',
    pos_report: r
      ? {
          bills_total: N(r.gross_kobo - r.discounts_kobo),
          covers: r.covers,
          bills: r.bills,
          card: N(r.card_kobo),
          cash: N(r.cash_kobo),
          upi: r.upi_kobo === null ? null : N(r.upi_kobo),
          bank_transfer: N(r.transfer_kobo - (r.upi_kobo ?? 0)),
        }
      : null,
    purchases: {
      total: N(f.purchases.total),
      on_credit: N(f.purchases.credit),
      paid_in_cash: N(f.purchases.cash),
      bills: f.purchases.count,
    },
    purchase_to_sales: pct(f.purchaseToSalesBp),
    costs: N(f.costs),
    cash_count:
      f.cashDifference === null
        ? 'not counted yet'
        : f.cashDifference === 0
          ? 'exact'
          : `${f.cashDifference > 0 ? 'over' : 'short'} by ${N(Math.abs(f.cashDifference))}`,
    closed: !!nums.close?.closed_at,
    closed_clean: nums.close?.clean ?? null,
    clean_days_in_a_row: nums.cleanStreak,
    entries: es.slice(0, 80).map((e) => ({
      type: ENTRY_LABEL[e.entry_type] ?? e.entry_type,
      memo: clip(e.memo, 120),
      amount: N(entryAmount(e)),
      posted_by: e.posted_by ? plainName(names.get(e.posted_by) ?? 'someone') : 'the system',
      at: e.posted_at,
    })),
    more_entries: Math.max(0, es.length - 80),
  };
}

async function businessSummary(ctx: AskContext, i: { from: string; to: string; outlet?: string }) {
  const o = pick(ctx, i.outlet),
    p = period(ctx, i.from, i.to, 731);
  const d = await insights(ctx.me, o.id, rangeFor('custom', ctx.today, p));
  const t = d.totals,
    b = d.before;
  return {
    outlet: o.name,
    from: p.from,
    to: p.to,
    compared_with: { from: d.previous.from, to: d.previous.to },
    grouped_by: d.range.grain,
    net_sales: N(t.netSales),
    net_sales_before: N(b.netSales),
    net_sales_change: change(d.tiles.netSales.changeBp),
    cost_of_sales: N(t.costOfSales),
    operating_costs: N(t.operating),
    costs_by_head: Object.entries(t.heads)
      .filter(([, v]) => v)
      .sort((x, y) => y[1] - x[1])
      .map(([code, v]) => ({
        head: HEAD_NAMES[code] ?? code,
        amount: N(v),
        share_of_net_sales: t.netSales > 0 ? pct(basisPoints(v, t.netSales)) : null,
      })),
    profit: N(t.profit),
    profit_before: N(b.profit),
    profit_change: change(d.tiles.profit.changeBp),
    purchase_to_sales: pct(t.purchaseToSalesBp),
    purchase_to_sales_before: pct(b.purchaseToSalesBp),
    covers: t.covers,
    average_spend_per_cover: N(t.avgSpend),
    average_spend_change: change(d.tiles.avgSpend.changeBp),
    by_period: d.growth.map((g) => ({
      period: g.label,
      net_sales: N(g.netSales),
      profit: N(g.profit),
      covers: g.covers,
      still_running: g.partial || undefined,
    })),
    cash_flow: d.flow.map((f) => ({
      period: f.label,
      money_in: N(f.totalIn),
      money_out: N(f.totalOut),
      to_suppliers: N(f.out.suppliers),
      costs: N(f.out.costs),
      net: N(f.net),
      cash_on_hand_at_end: N(f.cash),
      bank_at_end: N(f.bank),
    })),
    cash_and_bank: {
      at_start: { cash: N(d.opening.cash), bank: N(d.opening.bank) },
      at_end: { cash: N(d.closing.cash), bank: N(d.closing.bank) },
    },
  };
}

async function moneyOwed(ctx: AskContext, i: { days_ahead?: number; supplier?: string; outlet?: string }) {
  const o = pick(ctx, i.outlet),
    ahead = i.days_ahead ?? 14,
    until = addDays(ctx.today, ahead);
  const [balances, bills] = await Promise.all([supplierBalances({ personId: ctx.me }, o.id), dues(ctx.me, o.id)]);
  const mine = <T>(rows: T[], name: (r: T) => string) =>
    i.supplier ? rows.filter((r) => matches(i.supplier!, name(r))) : rows;
  const owing = mine(balances, (b) => b.name)
    .filter((b) => b.owed_kobo !== 0)
    .sort((a, b) => b.owed_kobo - a.owed_kobo);
  const open = mine(bills, (d) => d.supplierName).filter((d) => d.outstanding > 0);
  if (i.supplier && !owing.length && !open.length && !balances.some((b) => matches(i.supplier!, b.name)))
    throw new ToolError(`No supplier called "${i.supplier}" at ${o.name}.`);
  const bill = (d: (typeof open)[number]) => ({
    supplier: d.supplierName,
    invoice: d.invoice_no,
    received: d.business_date,
    outstanding: N(d.outstanding),
    due: d.due_date,
  });
  const overdue = open.filter((d) => d.due_date && d.due_date < ctx.today),
    soon = open.filter((d) => d.due_date && d.due_date >= ctx.today && d.due_date <= until);
  const undated = open.filter((d) => !d.due_date);
  const total = (rows: { outstanding: number }[]) => N(rows.reduce((t, r) => t + r.outstanding, 0));
  return {
    outlet: o.name,
    today: ctx.today,
    owed_to_suppliers: N(owing.reduce((t, b) => t + b.owed_kobo, 0)),
    by_supplier: owing.map((b) => ({ supplier: b.name, owed: N(b.owed_kobo) })),
    overdue: { total: total(overdue), bills: overdue.map(bill) },
    [`due_in_the_next_${ahead}_days`]: { total: total(soon), bills: soon.map(bill) },
    without_a_due_date: { total: total(undated), bills: undated.length },
  };
}

async function findTransactions(
  ctx: AskContext,
  i: { from: string; to: string; supplier?: string; type?: string; posted_by?: string; text?: string; outlet?: string },
) {
  const o = pick(ctx, i.outlet),
    p = period(ctx, i.from, i.to, 93);
  const rows = await transactions(ctx.me, o.id, p.from, p.to);
  const byEntry = new Map<
    number,
    { day: string; type: string; memo: string; posted_by: string; supplier: string; amount: number; note: string }
  >();
  for (const r of rows) {
    const e = byEntry.get(r.entryId) ?? {
      day: r.day,
      type: r.type,
      memo: r.memo,
      posted_by: r.postedBy,
      supplier: '',
      amount: 0,
      note: r.note,
    };
    e.amount += r.debit;
    if (r.supplier && !e.supplier) e.supplier = r.supplier;
    byEntry.set(r.entryId, e);
  }
  const hits = [...byEntry.values()]
    .filter(
      (e) =>
        (!i.supplier || matches(i.supplier, e.supplier || e.memo)) &&
        (!i.type || matches(i.type, e.type)) &&
        (!i.posted_by || matches(i.posted_by, e.posted_by)) &&
        (!i.text || matches(i.text, `${e.memo} ${e.supplier}`)),
    )
    .sort((a, b) => b.day.localeCompare(a.day));
  return {
    outlet: o.name,
    from: p.from,
    to: p.to,
    matching_entries: hits.length,
    total_amount: N(hits.reduce((t, e) => t + e.amount, 0)),
    entries: hits.slice(0, 100).map((e) => ({
      day: e.day,
      type: e.type,
      memo: clip(e.memo, 120),
      supplier: e.supplier || undefined,
      amount: N(e.amount),
      posted_by: plainName(e.posted_by) || 'the system',
      note: e.note || undefined,
    })),
    more_not_shown: Math.max(0, hits.length - 100),
  };
}

async function teamActivity(ctx: AskContext, i: { person?: string; days?: number; outlet?: string }) {
  const o = pick(ctx, i.outlet),
    days = i.days ?? 7;
  const people = await peopleAt(o.id);
  const nameOf = (p: (typeof people)[number]) => plainName(p.people?.display_name ?? 'Someone');
  let personId: string | null = null;
  if (i.person?.trim()) {
    const p = people.find((x) => matches(i.person!, nameOf(x)) || matches(i.person!, roleLabel(x.role, x.duties)));
    if (!p)
      throw new ToolError(
        `No one called "${i.person}" at ${o.name}. People there: ${[...new Set(people.map(nameOf))].join(', ')}.`,
      );
    personId = p.person_id;
  }
  const rows = await activity(o.id, ctx.me, personId, days, 200);
  const names = new Map(people.map((p) => [p.person_id, nameOf(p)]));
  const active = (p: (typeof people)[number]) =>
    p.active_from <= ctx.today && (p.active_to === null || p.active_to >= ctx.today) && !p.ended_at;
  return {
    outlet: o.name,
    days,
    team: people.filter(active).map((p) => ({ name: nameOf(p), role: roleLabel(p.role, p.duties) })),
    things_done_by_person: Object.fromEntries([
      ...rows.reduce((m, r) => {
        const k = r.person_id ? (names.get(r.person_id) ?? 'Someone') : 'the system';
        return m.set(k, (m.get(k) ?? 0) + 1);
      }, new Map<string, number>()),
    ]),
    activity: some(
      rows.map((r) => ({
        when: r.at,
        who: r.person_id ? (names.get(r.person_id) ?? 'Someone') : 'the system',
        what: clip(r.title, 120),
        detail: clip(r.detail, 160),
        amount: N(r.amount_kobo),
      })),
      100,
    ),
  };
}

const TOOLS = {
  whats_waiting: {
    description:
      'Everything waiting on the owner at an outlet right now: stopped bills, orders, requests, new suppliers, costs and adjustments to approve, supplier payments due, days whose card or UPI money the bank has not settled, open reconciliation differences, and unread notifications. Use for "what\'s pending", "anything for me", "what needs my attention".',
    input: z.object({ outlet: outletField }),
    run: whatsWaiting,
  },
  day_at_outlet: {
    description:
      'One business day: sales (net sales, service charge, taxes by head, discounts, card, UPI), the POS report with covers, purchases, costs, the cash count, whether the day is closed and clean, and every entry posted that day with who posted it. Use for "how was yesterday", "who posted what today", "did we close clean".',
    input: z.object({
      date: day.optional().describe('The business day, YYYY-MM-DD. Leave out for today.'),
      outlet: outletField,
    }),
    run: dayAtOutlet,
  },
  business_summary: {
    description:
      'Growth and cash over a period of up to two years: net sales, cost of sales, operating costs by head, profit, purchase-to-sales, covers and average spend, each against the period just before; the same by day, week or month; money in and out of cash and bank; and cash and bank at the start and end. Use for "how did we do this week/month", "where did the money go", "are we growing", "cash and bank now".',
    input: z.object({
      from: day.describe('First day, YYYY-MM-DD.'),
      to: day.describe('Last day, YYYY-MM-DD; today at most.'),
      outlet: outletField,
    }),
    run: businessSummary,
  },
  money_owed: {
    description:
      'What is owed to suppliers: the balance with each, bills overdue, bills due in the next few days, and bills without a due date. Use for "who do we owe", "what\'s due this week", "how much do we owe Azadpur Fresh Veg".',
    input: z.object({
      days_ahead: z
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .describe('How many days ahead counts as due soon. Default 14.'),
      supplier: z.string().max(80).optional().describe('One supplier, by name.'),
      outlet: outletField,
    }),
    run: moneyOwed,
  },
  find_transactions: {
    description:
      'Entries in the books over up to 93 days, newest first, with type, memo, supplier, amount and who posted it, and the total of what matched. Filter by supplier, entry type (Purchase bill, Supplier payment, Cost, Sales day, Settlement (card or UPI), Cash count, Cash banked, Adjustment, Credit note, Supplier advance), who posted it, or words in the memo. Use for "what did we buy from X", "all payments last week", "what did Ramesh post".',
    input: z.object({
      from: day.describe('First day, YYYY-MM-DD.'),
      to: day.describe('Last day, YYYY-MM-DD.'),
      supplier: z.string().max(80).optional(),
      type: z.string().max(40).optional(),
      posted_by: z.string().max(80).optional(),
      text: z.string().max(80).optional(),
      outlet: outletField,
    }),
    run: findTransactions,
  },
  team_activity: {
    description:
      'The team at an outlet (names and roles) and what they did over the last few days: bills received, orders, requests, approvals, payments, closes. Use for "what has the GM done today", "who received bills this week", "is anyone doing anything odd".',
    input: z.object({
      person: z.string().max(80).optional().describe('One person, by name or role.'),
      days: z.number().int().min(1).max(31).optional().describe('How many days back. Default 7.'),
      outlet: outletField,
    }),
    run: teamActivity,
  },
} as const;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];

/** What the owner sees while a tool runs, so the wait says what's happening. */
export const TOOL_STATUS: Record<ToolName, string> = {
  whats_waiting: 'Checking what’s waiting for you',
  day_at_outlet: 'Reading the day’s books',
  business_summary: 'Adding up sales, costs and cash',
  money_owed: 'Checking what’s owed to suppliers',
  find_transactions: 'Looking through the entries',
  team_activity: 'Checking what the team did',
};

/** The tools as Claude sees them, described from the same schemas the inputs are checked against. */
export const toolDefinitions = (): Anthropic.Beta.BetaTool[] =>
  TOOL_NAMES.map((name) => {
    const { $schema: _, ...schema } = z.toJSONSchema(TOOLS[name].input) as Record<string, unknown>;
    return {
      name,
      description: TOOLS[name].description,
      input_schema: schema as Anthropic.Beta.BetaTool['input_schema'],
      eager_input_streaming: true,
    };
  });

const LIMIT = 60_000; // characters of result; more than this is a period too long to read in one go

/**
 * Runs one tool call. The input is checked against the tool's schema first: with eager input streaming the API passes
 * it on unchecked. Whatever goes wrong comes back as an error result for Claude, never as a thrown error.
 */
export async function runTool(
  ctx: AskContext,
  name: string,
  input: unknown,
): Promise<{ content: string; isError: boolean }> {
  const tool = TOOLS[name as ToolName];
  if (!tool) return { content: `There is no tool called ${name}.`, isError: true };
  const parsed = tool.input.safeParse(input);
  if (!parsed.success)
    return {
      content: `The input didn't fit: ${parsed.error.issues.map((x) => `${x.path.join('.') || 'input'} ${x.message}`).join('; ')}.`,
      isError: true,
    };
  try {
    const out = JSON.stringify(await (tool.run as (c: AskContext, i: unknown) => Promise<unknown>)(ctx, parsed.data));
    return out.length > LIMIT
      ? {
          content:
            'That is too much to read at once. Ask for a shorter period or narrow it to a supplier, type or person.',
          isError: true,
        }
      : { content: out, isError: false };
  } catch (e) {
    if (e instanceof ToolError) return { content: e.message, isError: true };
    console.error('ask tool failed', name, e);
    return { content: 'The books could not be read just now.', isError: true };
  }
}

/**
 * The entries a lookup read, as a link the screen shows under the answer: built here from the checked input, never from
 * the answer's words. Only for the outlet the owner is in (the entries screen shows that outlet).
 */
export function sourceFor(ctx: AskContext, name: string, input: unknown): { label: string; href: string } | null {
  const i = (input ?? {}) as Record<string, unknown>;
  if (i.outlet && i.outlet !== ctx.outlet.name && i.outlet !== ctx.outlet.id) return null;
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const span = (from: string, to: string) => (from === to ? dayName(from) : `${dayName(from)} to ${dayName(to)}`);
  if (name === 'day_at_outlet') {
    const date = day(i.date) ?? ctx.today;
    return { label: `Entries, ${dayName(date)}`, href: dayHref(date) };
  }
  const from = day(i.from),
    to = day(i.to);
  if (!from || !to) return null;
  if (name === 'business_summary') return { label: `Entries, ${span(from, to)}`, href: entriesHref({ from, to }) };
  if (name === 'find_transactions') {
    const type = typeof i.type === 'string' && i.type in ENTRY_TYPE_NAMES ? i.type : undefined;
    return {
      label: `${type ? ENTRY_TYPE_NAMES[type as keyof typeof ENTRY_TYPE_NAMES] : 'Entries'}, ${span(from, to)}`,
      href: entriesHref({ from, to, type }),
    };
  }
  return null;
}
