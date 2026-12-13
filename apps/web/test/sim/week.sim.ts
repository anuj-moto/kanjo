import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ASSISTANT_NAME,
  DEFAULT_POLICY,
  formatRupees,
  makePin,
  moneyParts,
  parsePosText,
  type PaymentMethod,
} from '@kanjo/core';
import { claude } from '../support/setup';
import { as, settle } from '../support/next';
import { psql } from '../support/stack';
import { serviceRpc, serviceSelect } from '../support/rest';
import { detailsFor, startBill, totalOf } from '../support/bills';
import { photo } from '../support/photos';
import type { FloorRoleKey, Person, RoleKey } from '../support/world';
import { askForBill, order as guestOrder, phone as guestPhone, type Answer, type Phone } from '../support/guest';
import { submitBill } from '@/app/(app)/receive/actions';
import { decideOrder, didntCome, placeOrders, sentToSupplier } from '@/app/(app)/orders/actions';
import { resolveException } from '@/app/(app)/exceptions/actions';
import { sendCost, sendRequest } from '@/app/(app)/record/actions';
import { decideRequest, markRequestDone } from '@/app/(app)/requests/actions';
import { judgeCost } from '@/app/(app)/costs/actions';
import { paySupplier } from '@/app/(app)/payments/actions';
import {
  approveCashDifference,
  buildSalesReport,
  closeTheDay,
  enterSettlement,
  enterUpiSettlement,
  giveVoidReason,
  payOutTips,
  saveBanking,
  saveCashNote,
  saveCount,
  saveSalesReport,
  saveSlip,
} from '@/app/(app)/close/actions';
import { unlockTheDay } from '@/app/(app)/today/actions';
import { endAccess, newPerson, setPinFor } from '@/app/(app)/people/actions';
import { signInWithPin } from '@/server/auth';
import { cookieJar } from '../support/next';
import { sessionCookie } from '../support/world';
import { judgeSupplier, proposeSupplier } from '@/app/(app)/suppliers/actions';
import { proposeLimits, signLimits } from '@/app/(app)/limits/actions';
import { decide, propose } from '@/app/(app)/adjustments/actions';
import {
  matchStatementLine,
  pasteStatement,
  saveBankBalance,
  saveSupplierStatement,
} from '@/app/(app)/reconcile/actions';
import { POST as askRoute } from '@/app/(app)/ask/route';
import { closeState, tipsOwed, type TablesDay } from '@/server/close';
import { dues } from '@/server/payments';
import { dayStatus, seal, supplierBalances, trialBalance } from '@/server/books';
import { bankView } from '@/server/accountant';
import { activity } from '@/server/people';
import { notices } from '@/server/notifications';
import { saveCategoryAction, saveDishAction, saveGuestPageAction, saveStationAction } from '@/app/(app)/menu/actions';
import { saveTableAction } from '@/app/(app)/tables/actions';
import {
  acceptGuestOrder,
  askDiscount,
  cancelDishes,
  decideApproval,
  declineGuestOrder,
  markServed,
  payBill,
  reopenPaidBill,
  sendStaffOrder,
  voidDishes,
} from '@/app/(app)/floor/actions';
import { markDish, moveTicket } from '@/app/(app)/station/actions';
import { GET as floorFeedRoute } from '@/app/(app)/floor/feed/route';
import { GET as stationFeedRoute } from '@/app/(app)/station/feed/route';
import { categoriesAt, dishesAt, stationsAt } from '@/server/menu';
import type { Board, OrderLineInput, PaymentPart, StationBoard, VisitDetail } from '@/server/floor';

// A simulated trading week at one Indian outlet (Mon 23 to Sun 29 Nov 2026, India time), driven through the app's own
// server actions as each person, on the isolated test stack. The database clock (kanjo_now) and the app's clock move
// together through each day, so the 06:00 cut-off, the 11:00 lock and due dates behave as they would in real time.
// Suppliers, prices, sales (GST, UPI) and every limit are Indian: the outlet starts on the India default limits.
// Every action is logged with the simulated time, who did it, what happened and how long it took; the logs and a
// summary are written to test/sim/out/.

/* ------------------------------------------------------------------ setup */

const OUT = path.join(__dirname, 'out');
// Bills a day: 40 to 50 by default (SIM_BILLS_MIN / SIM_BILLS_MAX to change it).
const BILLS_MIN = Number(process.env.SIM_BILLS_MIN ?? 40),
  BILLS_MAX = Number(process.env.SIM_BILLS_MAX ?? 50);
const WEEK = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
const DAYNAME = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const plusDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

// A seeded random source, so a run can be repeated exactly.
let seed = Number(process.env.SIM_SEED ?? 20261123);
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
/** Paise as a person types them: whole rupees, or with both paise digits ("412.50", never "412.5"). */
const typed = (k: number) => (k % 100 ? (k / 100).toFixed(2) : String(k / 100));
/** Paise as the GM types a checked figure: Indian grouping, paise only when not zero ("1,23,456", "3,787.62"), no ₹. */
const grouped = (k: number) => {
  const p = moneyParts(k);
  return `${p.sign ? '-' : ''}${p.whole}${p.fraction ? `.${p.fraction}` : ''}`;
};
/** Paise with both decimals, as a printout lines its figures up ("1,23,456.00"). */
const printed = (k: number) => {
  const p = moneyParts(k);
  return `${p.sign ? '-' : ''}${p.whole}.${p.fraction || '00'}`;
};
/** A number of rupees as the app shows it: ₹1,23,456 or ₹1,23,456.50. */
const rs = (rupees: number) => formatRupees(Math.round(rupees * 100));
/** Prices are whole rupees; every base price is ₹100 or more, so a whole rupee moves a price by 1% at most. */
const round = (n: number, to = 1) => Math.max(to, Math.round(n / to) * to);

// The India default limits the outlet starts on (policy-1.0), in rupees. The week's planned cases sit just inside or
// just outside them, as they would in a real Indian outlet.
const NO_ORDER_LIMIT = DEFAULT_POLICY.noOrderLimit / 100; // ₹25,000: the biggest bill without an order
const MAJOR = DEFAULT_POLICY.majorAmount / 100; // ₹5,000: at or above it the GM sends a request on to the owner
const CASH_TOLERANCE = DEFAULT_POLICY.cashTolerance / 100; // ₹500: a cash difference up to this needs no note
const CASH_GM_LIMIT = DEFAULT_POLICY.cashGmLimit / 100; // ₹2,000: beyond this the owner approves the difference
// On Thursday the owner and the accountant raise the no-order limit from Friday; the big rice bill stays above it.
const RAISED_NO_ORDER_LIMIT = 40_000;

const BUSINESS = 'Tamarind Table Hospitality (week sim)';
const OUTLET = 'Tamarind Table, Powai (week sim)';

type SupKey = 'veg' | 'dairy' | 'fish' | 'meat' | 'drinks' | 'dry' | 'gas';
const SUPPLIERS: Record<SupKey, { name: string; contact: string; terms: number; items: [string, number][] }> = {
  veg: {
    name: 'Fresh Farm Vegetables',
    contact: 'Ramesh',
    terms: 3,
    items: [
      ['Tomatoes (crate)', 900],
      ['Onions (bag)', 1600],
      ['Potatoes (bag)', 1300],
      ['Capsicum (kg)', 120],
      ['Ginger (kg)', 160],
      ['Green chillies (kg)', 100],
    ],
  },
  dairy: {
    name: 'Powai Dairy',
    contact: 'Lakshmi',
    terms: 7,
    items: [
      ['Paneer (kg)', 380],
      ['Milk (12 L crate)', 720],
      ['Curd (5 kg tub)', 400],
      ['Butter (500 g pack)', 285],
      ['Fresh cream (litre)', 230],
    ],
  },
  fish: {
    name: 'Konkan Coast Seafood',
    contact: 'Sandeep',
    terms: 0,
    items: [
      ['Pomfret (kg)', 900],
      ['Prawns (kg)', 550],
      ['Surmai (kg)', 750],
      ['Rawas (kg)', 700],
    ],
  },
  meat: {
    name: 'Crawford Market Meats',
    contact: 'Salim',
    terms: 7,
    items: [
      ['Chicken (kg)', 240],
      ['Mutton (kg)', 780],
      ['Chicken boneless (kg)', 320],
      ['Eggs (tray of 30)', 190],
    ],
  },
  drinks: {
    name: 'City Beverages',
    contact: 'Farhan',
    terms: 7,
    items: [
      ['Soft drinks (crate)', 480],
      ['Mineral water (case)', 240],
      ['Beer (case of 12)', 1900],
      ['Fruit juice (case)', 1250],
    ],
  },
  dry: {
    name: 'Vashi Grain Traders',
    contact: 'Mahesh',
    terms: 14,
    items: [
      ['Basmati rice (25kg bag)', 2900],
      ['Sunflower oil (15L tin)', 2150],
      ['Atta (10kg bag)', 480],
      ['Toor dal (kg)', 165],
      ['Chana dal (kg)', 110],
    ],
  },
  gas: { name: 'Andheri Gas Agency', contact: 'Imran', terms: 0, items: [['LPG cylinder (19 kg)', 1780]] },
};
const SUP_KEYS = Object.keys(SUPPLIERS) as SupKey[];
const RICE = 'Basmati rice (25kg bag)';

type Role = RoleKey | 'receiver2';
const TEAM: { key: Role; name: string; role: string; duties: string }[] = [
  { key: 'owner', name: 'Vikram', role: 'owner', duties: '{}' },
  { key: 'accountant', name: 'Priya (accountant)', role: 'accountant', duties: '{}' },
  { key: 'gm', name: 'Kavita (GM)', role: 'gm', duties: '{}' },
  { key: 'receiver', name: 'Ravi (receiver)', role: 'staff', duties: '{receiving}' },
  { key: 'receiver2', name: 'Deepak (receiver)', role: 'staff', duties: '{receiving}' },
  { key: 'chef', name: 'Sanjay (head chef)', role: 'staff', duties: '{ordering}' },
];
// The weekend receiver the owner adds on Wednesday, and the stranger a role check tries to add.
const COVER = { name: 'Sunil (weekend receiver)', phone: '+919812345678' };
const INTRUDER_PHONE = '+919000000000';

let outlet = '';
const P = {} as Record<Role, Person>;
const S = {} as Record<SupKey, string>;
const lastPrice = new Map<string, number>();
for (const k of SUP_KEYS) for (const [item, price] of SUPPLIERS[k].items) lastPrice.set(`${k}|${item}`, price);

/* ------------------------------------------------------------------ clock */

let today = WEEK[0]!,
  nowHm = '00:00',
  dayIx = 0;
function clock(date: string, hm: string) {
  const iso = `${date}T${hm}:00+05:30`;
  psql(`update kanjo_sim.clock set at = ${q(iso)};`);
  vi.setSystemTime(new Date(iso));
  nowHm = hm;
}

/* ------------------------------------------------------------------ the log */

interface Ev {
  seq: number;
  day: string;
  date: string;
  time: string;
  role: Role | FloorRole | 'guest';
  who: string;
  action: string;
  detail: string;
  outcome: string;
  ok: boolean;
  expected: 'ok' | 'refuse' | 'route';
  ms: number;
  flag?: string;
}
const LOG: Ev[] = [];
const FINDINGS: { severity: 'high' | 'medium' | 'low'; title: string; detail: string; day: string }[] = [];
const BILLS: {
  date: string;
  time: string;
  by: string;
  supplier: string;
  lines: number;
  total: number;
  mode: string;
  order: boolean;
  scenario: string;
  outcome: string;
  resolvedBy?: string;
}[] = [];
const CHECKS: { date: string; check: string; ok: boolean; detail: string }[] = [];
const CLOSES: Record<string, Record<string, unknown>> = {};

function finding(severity: 'high' | 'medium' | 'low', title: string, detail: string) {
  FINDINGS.push({ severity, title, detail, day: today });
}

function summarize(r: any): { outcome: string; ok: boolean } {
  if (r === undefined || r === null) return { outcome: 'done', ok: true };
  if (r instanceof Response) return { outcome: `HTTP ${r.status}`, ok: r.ok };
  if (typeof r !== 'object') return { outcome: String(r), ok: true };
  if ('kind' in r) {
    const k = r.kind as string;
    if (k === 'posted') return { outcome: `posted ${formatRupees(r.total ?? 0)} (${r.mode ?? ''})`, ok: true };
    if (k === 'exception') return { outcome: `stopped for ${r.assignedRole}`, ok: true };
    if (k === 'checked')
      return {
        outcome: `checked: ${r.outcome?.verdict ?? '?'}${r.outcome?.message ? ` (${String(r.outcome.message).slice(0, 80)})` : ''}`,
        ok: r.outcome?.verdict !== 'blocked' && r.outcome?.verdict !== 'question',
      };
    if (k === 'sent')
      return {
        outcome: `sent ${r.orders?.length ?? 0} order(s): ${(r.orders ?? []).map((o: any) => o.status).join(', ')}`,
        ok: true,
      };
    if (k === 'done') return { outcome: `done (${r.status ?? ''})`, ok: true };
    return { outcome: `${k}${r.message ? `: ${r.message}` : ''}`, ok: false };
  }
  if ('ok' in r)
    return {
      outcome: r.ok
        ? `ok${r.note ? ` (${r.note})` : ''}${r.difference !== undefined ? ` difference ${formatRupees(r.difference)}` : ''}`
        : `refused: ${r.message}`,
      ok: !!r.ok,
    };
  return { outcome: JSON.stringify(r).slice(0, 120), ok: true };
}

async function act<T>(
  role: Role,
  action: string,
  detail: string,
  run: () => Promise<T>,
  expected: Ev['expected'] = 'ok',
): Promise<T | undefined> {
  progress(`  > ${today} ${nowHm} ${P[role].name} starts ${action}`);
  await as(P[role]);
  const t0 = performance.now();
  let r: T | undefined, err: unknown;
  try {
    r = await run();
    await settle();
  } catch (e) {
    err = e;
  }
  const ms = Math.round(performance.now() - t0);
  const s = err ? { outcome: `ERROR: ${(err as Error).message?.slice(0, 200)}`, ok: false } : summarize(r);
  const ev: Ev = {
    seq: LOG.length + 1,
    day: DAYNAME[dayIx]!,
    date: today,
    time: nowHm,
    role,
    who: P[role].name,
    action,
    detail,
    outcome: s.outcome,
    ok: s.ok,
    expected,
    ms,
  };
  if (err) {
    ev.flag = 'crash';
    finding('high', `${action} threw an error`, `${P[role].name} at ${today} ${nowHm}: ${s.outcome}`);
  } else if (expected === 'refuse' && s.ok) {
    ev.flag = 'permission';
    finding('high', `${P[role].name} was allowed to ${action}`, `Expected a refusal for this role; got: ${s.outcome}`);
  } else if (expected === 'ok' && !s.ok) ev.flag = 'refused';
  if (ms > 3000) finding('low', `${action} was slow`, `${ms} ms at ${today} ${nowHm}`);
  LOG.push(ev);
  progress(`${ev.date} ${ev.time} ${ev.who} | ${ev.action} | ${ev.outcome} | ${ev.ms}ms`);
  return r;
}

function progress(line: string) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'progress.log'), `${line}\n`);
}

/* ------------------------------------------------------------------ the outlet */

function buildOutlet() {
  outlet = randomUUID();
  const business = randomUUID();
  // Indian mobiles (+91, ten digits starting 6 to 9), all different, and never the local seed's +91 98000 000xx.
  const used = new Set<string>([COVER.phone, INTRUDER_PHONE]);
  const phone = (): string => {
    const n = `+91${int(6, 9)}${String(int(0, 999_999_999)).padStart(9, '0')}`;
    if (used.has(n) || n.startsWith('+9198000000')) return phone();
    used.add(n);
    return n;
  };
  for (const t of TEAM)
    P[t.key] = {
      id: randomUUID(),
      name: t.name,
      phone: phone(),
      pin: makePin(),
      role: (t.key === 'receiver2' ? 'receiver' : t.key) as RoleKey,
    };
  for (const k of SUP_KEYS) S[k] = randomUUID();
  psql(`
    insert into public.businesses (id, name, state, pos_email_enabled) values (${q(business)}, ${q(BUSINESS)}, 'Maharashtra', true);
    insert into public.outlets (id, name, business_id, city) values (${q(outlet)}, ${q(OUTLET)}, ${q(business)}, 'Mumbai');
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      ${TEAM.map((t) => `(${q(P[t.key].id)}, ${q(t.name)}, ${q(P[t.key].phone)}, extensions.crypt(${q(P[t.key].pin)}, extensions.gen_salt('bf', 4)), now())`).join(',\n      ')};
    insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
      ${TEAM.map((t) => `(${q(P[t.key].id)}, ${q(outlet)}, ${q(t.role)}, ${q(t.duties)}, date '2026-11-01')`).join(',\n      ')};
    insert into public.suppliers (id, outlet_id, name, phone, contact_name, supplies, payment_terms_days) values
      ${SUP_KEYS.map((k, i) => `(${q(S[k])}, ${q(outlet)}, ${q(SUPPLIERS[k].name)}, '+91982001231${i}', ${q(SUPPLIERS[k].contact)}, ${q(k)}, ${SUPPLIERS[k].terms})`).join(',\n      ')};
    set kanjo.test_clock = '2026-11-22 20:00+05:30';
    select public.post_entry(${q(outlet)}, public.business_date_for(public.kanjo_now()), 'opening', 'Opening balances', ${q(`opening:${outlet}`)},
      '[{"account":"1000","debit":5000000},{"account":"1020","debit":250000000},{"account":"3900","credit":255000000}]', 'posting-1.0', ${q(P.accountant.id)});
    reset kanjo.test_clock;
  `);
}

/* ------------------------------------------------------------------ the till */

/** Cash the books expect in the till right now, in rupees. */
const till = async () => (await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: today })) / 100;
/** Cash is used only when the till can cover it with ₹3,000 to spare, as a real GM would. */
async function cashIfAffordable(amount: number, want: boolean): Promise<'cash' | 'credit'> {
  return want && (await till()) >= amount + 3_000 ? 'cash' : 'credit';
}

/* ------------------------------------------------------------------ receiving */

const usedInvoices: { sup: SupKey; invoice: string }[] = [];
let invoiceSeq = 1000;

interface BillPlan {
  by: Role;
  sup: SupKey;
  lines: [string, number, number][];
  mode?: 'credit' | 'cash';
  orderId?: number | null;
  scenario: string;
  invoice?: string;
  billDate?: string;
  photos?: ('bill_photo' | 'goods_photo')[];
  duplicateOverride?: boolean;
  typedTotal?: number;
}

function lineFor(
  sup: SupKey,
  drift: [number, number] = [-0.03, 0.05],
  qtyRange: [number, number] = [1, 12],
): [string, number, number] {
  const [item] = pick(SUPPLIERS[sup].items);
  const base = lastPrice.get(`${sup}|${item}`)!;
  const price = round(base * (1 + drift[0] + rand() * (drift[1] - drift[0])));
  return [item, int(...qtyRange), price];
}

async function receive(plan: BillPlan) {
  const invoice = plan.invoice ?? `${plan.sup.toUpperCase()}-${invoiceSeq++}`;
  const spec = {
    by: P[plan.by],
    supplierId: S[plan.sup],
    invoice,
    lines: plan.lines,
    mode: plan.mode ?? 'credit',
    orderId: plan.orderId ?? null,
    billDate: plan.billDate,
    photos: plan.photos,
    typedTotal: plan.typedTotal,
  };
  let documentId = 0;
  const r = await act(
    plan.by,
    'receive bill',
    `${SUPPLIERS[plan.sup].name} ${invoice}: ${plan.lines.map(([i, n, p]) => `${n} × ${i} @${rs(p)}`).join('; ')} [${plan.scenario}]`,
    async () => {
      const s = await startBill(spec);
      documentId = s.documentId;
      return submitBill({
        ...detailsFor(spec, documentId),
        ...(plan.duplicateOverride ? { duplicateOverride: true } : {}),
      });
    },
    plan.scenario === 'normal' || plan.scenario === 'order delivery' || plan.scenario === 'burst' ? 'ok' : 'route',
  );
  const outcome = r ? summarize(r).outcome : 'error';
  if ((r as any)?.kind === 'posted')
    for (const [item, , price] of plan.lines) lastPrice.set(`${plan.sup}|${item}`, price);
  if ((r as any)?.kind === 'posted' || (r as any)?.kind === 'exception') usedInvoices.push({ sup: plan.sup, invoice });
  BILLS.push({
    date: today,
    time: nowHm,
    by: P[plan.by].name,
    supplier: SUPPLIERS[plan.sup].name,
    lines: plan.lines.length,
    total: totalOf(plan.lines),
    mode: plan.mode ?? 'credit',
    order: !!plan.orderId,
    scenario: plan.scenario,
    outcome,
  });
  return { r: r as any, documentId };
}

/** Bills fired at once by one receiver, as a burst of deliveries arriving together. */
async function burst(by: Role, plans: BillPlan[]) {
  await as(P[by]);
  const t0 = performance.now();
  const results = await Promise.allSettled(
    plans.map(async (plan) => {
      const invoice = `${plan.sup.toUpperCase()}-${invoiceSeq++}`;
      const spec = { by: P[by], supplierId: S[plan.sup], invoice, lines: plan.lines, mode: plan.mode ?? 'credit' };
      const s = await startBill(spec);
      const r = await submitBill(detailsFor(spec, s.documentId));
      return { plan, invoice, r };
    }),
  );
  const ms = Math.round(performance.now() - t0);
  let posted = 0;
  for (const res of results) {
    if (res.status === 'fulfilled') {
      const { plan, invoice, r } = res.value;
      const s = summarize(r);
      if ((r as any).kind === 'posted') {
        posted++;
        for (const [item, , price] of plan.lines) lastPrice.set(`${plan.sup}|${item}`, price);
        usedInvoices.push({ sup: plan.sup, invoice });
      }
      BILLS.push({
        date: today,
        time: nowHm,
        by: P[by].name,
        supplier: SUPPLIERS[plan.sup].name,
        lines: plan.lines.length,
        total: totalOf(plan.lines),
        mode: plan.mode ?? 'credit',
        order: false,
        scenario: 'burst',
        outcome: s.outcome,
      });
      LOG.push({
        seq: LOG.length + 1,
        day: DAYNAME[dayIx]!,
        date: today,
        time: nowHm,
        role: by,
        who: P[by].name,
        action: 'receive bill (burst)',
        detail: `${SUPPLIERS[plan.sup].name} ${invoice}`,
        outcome: s.outcome,
        ok: s.ok,
        expected: 'ok',
        ms: Math.round(ms / plans.length),
        ...(s.ok ? {} : { flag: 'refused' }),
      });
    } else {
      finding(
        'high',
        'A bill in a burst of simultaneous bills failed',
        String(res.reason?.message ?? res.reason).slice(0, 200),
      );
      LOG.push({
        seq: LOG.length + 1,
        day: DAYNAME[dayIx]!,
        date: today,
        time: nowHm,
        role: by,
        who: P[by].name,
        action: 'receive bill (burst)',
        detail: 'burst',
        outcome: `ERROR: ${String(res.reason?.message ?? res.reason).slice(0, 160)}`,
        ok: false,
        expected: 'ok',
        ms,
        flag: 'crash',
      });
    }
  }
  return { posted, total: plans.length, ms };
}

/* ------------------------------------------------------------------ helpers that read the books */

const openExceptions = () =>
  serviceSelect<{ id: number; assigned_role: string; document_id: number; reason: string | null }>(
    `exceptions?select=id,assigned_role,document_id&outlet_id=eq.${outlet}&status=eq.open&order=id`,
  ).catch(async () =>
    serviceSelect<{ id: number; assigned_role: string; document_id: number }>(
      `exceptions?select=id,assigned_role,document_id&outlet_id=eq.${outlet}&status=eq.open&order=id`,
    ),
  );

async function resolveAllExceptions(why: string) {
  for (const x of await openExceptions()) {
    const role: Role = x.assigned_role === 'owner' ? 'owner' : 'gm';
    const choice = rand() < 0.1 ? 'reject' : role === 'owner' ? 'approve' : 'accept';
    const note =
      choice === 'reject'
        ? 'Not what we ordered, sending it back'
        : role === 'gm'
          ? pick([
              'Prices are up at the market this week',
              'Checked with the supplier, correct',
              'Late paper from last week, goods were received',
            ])
          : '';
    await act(role, `${choice} stopped bill`, `exception #${x.id} (${why})`, () =>
      resolveException(x.id, choice as any, note),
    );
    const b = BILLS.slice()
      .reverse()
      .find((bb) => bb.outcome.startsWith('stopped') && !bb.resolvedBy);
    if (b) b.resolvedBy = `${P[role].name}: ${choice}`;
  }
}

async function checks(label: string) {
  await as(P.accountant);
  try {
    const tb = await trialBalance({ personId: P.accountant.id }, outlet);
    const dr = tb.reduce((t, r) => t + r.debit_kobo, 0),
      cr = tb.reduce((t, r) => t + r.credit_kobo, 0);
    CHECKS.push({
      date: today,
      check: `${label}: books balance`,
      ok: dr === cr,
      detail: `debits ${formatRupees(dr)} = credits ${formatRupees(cr)}`,
    });
    if (dr !== cr) finding('high', 'The books did not balance', `${today}: ${dr} vs ${cr}`);
  } catch (e) {
    CHECKS.push({ date: today, check: `${label}: books balance`, ok: false, detail: (e as Error).message });
  }
  try {
    const s = await seal({ personId: P.accountant.id }, outlet);
    CHECKS.push({
      date: today,
      check: `${label}: tamper seal`,
      ok: s.brokenAt === null,
      detail: s.brokenAt === null ? 'every entry checks out' : `broken at entry ${s.brokenAt}`,
    });
    if (s.brokenAt !== null) finding('high', 'The tamper seal broke', `at entry ${s.brokenAt}`);
  } catch (e) {
    CHECKS.push({ date: today, check: `${label}: tamper seal`, ok: false, detail: (e as Error).message });
  }
  try {
    const bal = await supplierBalances({ personId: P.owner.id }, outlet);
    const neg = bal.filter((b: any) => b.owed_kobo < 0);
    CHECKS.push({
      date: today,
      check: `${label}: supplier balances`,
      ok: neg.length === 0,
      detail: bal.map((b: any) => `${b.name ?? b.supplier_id}: ${formatRupees(b.owed_kobo)}`).join(', '),
    });
    if (neg.length) finding('high', 'A supplier balance went negative', JSON.stringify(neg));
  } catch (e) {
    CHECKS.push({ date: today, check: `${label}: supplier balances`, ok: false, detail: (e as Error).message });
  }
}

/* ------------------------------------------------------------------ one day */

// Rupees over (+) or short (−) at each night's count. Against the India limits: −₹300 and +₹200 are within the ₹500
// tolerance (no note); −₹800 is over it, so the GM explains; −₹2,500 is over the ₹2,000 the GM can explain, so the owner
// approves it too.
const COUNT_PLAN = [0, -300, 0, -800, 200, -2500, 0];

async function morning(d: number) {
  // Settle yesterday's card sales.
  if (d > 0 && CLOSES[WEEK[d - 1]!]?.card) {
    clock(today, '09:30');
    const card = CLOSES[WEEK[d - 1]!]!.card as number;
    const fees = Math.round(card * 0.005);
    await act('accountant', 'enter card settlement', `${WEEK[d - 1]}: card ${rs(card)}, fees ${rs(fees)}`, () =>
      enterSettlement(WEEK[d - 1]!, String(card - fees), String(fees), `CARD-SET-${d}`),
    );
  }
  // And yesterday's UPI, which reaches the bank whole (a QR that pays the bank directly: no fee).
  if (d > 0 && CLOSES[WEEK[d - 1]!]?.transfer) {
    const upi = CLOSES[WEEK[d - 1]!]!.transfer as number;
    await act('accountant', 'enter UPI settlement', `${WEEK[d - 1]}: UPI ${rs(upi)}, no fee`, () =>
      enterUpiSettlement(WEEK[d - 1]!, String(upi), '', `UPI-SET-${d}`),
    );
  }
}

async function ordering() {
  clock(today, '07:45');
  const sups = SUP_KEYS.filter((k) => k !== 'gas')
    .sort(() => rand() - 0.5)
    .slice(0, int(3, 4));
  const groups = sups.map((sup) => ({
    supplierId: S[sup],
    items: Array.from({ length: int(2, 3) }, () => lineFor(sup))
      .filter((l, i, a) => a.findIndex((x) => x[0] === l[0]) === i)
      .map(([item, qty]) => ({ item, qty: String(qty) })),
  }));
  const placed: any = await act(
    'chef',
    'place orders',
    `${sups.map((s) => SUPPLIERS[s].name).join(', ')} for ${today}`,
    () => placeOrders({ forDate: today, requestId: null, note: '', groups }),
  );
  const orders: { id: number; sup: SupKey; items: { item: string; qty: string }[] }[] = [];
  if (placed?.kind === 'sent')
    placed.orders.forEach((o: any, i: number) => orders.push({ id: o.id, sup: sups[i]!, items: groups[i]!.items }));

  clock(today, '08:15');
  const approved: typeof orders = [];
  for (const o of orders) {
    const roll = rand();
    if (roll < 0.08) {
      await act('gm', 'reject order', `order #${o.id} ${SUPPLIERS[o.sup].name}`, () =>
        decideOrder(o.id, { action: 'reject', items: null, standing: null, note: 'We still have stock' }),
      );
    } else if (roll < 0.2) {
      await act('gm', 'escalate order', `order #${o.id} ${SUPPLIERS[o.sup].name}`, () =>
        decideOrder(o.id, {
          action: 'escalate',
          items: null,
          standing: null,
          note: 'Bigger than usual, the owner to decide',
        }),
      );
      clock(today, '08:40');
      const ok: any = await act('owner', 'approve order', `order #${o.id} (escalated)`, () =>
        decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' }),
      );
      if (ok?.ok) approved.push(o);
      clock(today, '08:15');
    } else {
      const reduce = rand() < 0.25;
      const items = reduce
        ? o.items.map((it) => ({ ...it, qty: String(Math.max(1, Math.floor(Number(it.qty) * 0.7))) }))
        : null;
      const ok: any = await act(
        'gm',
        reduce ? 'approve order (reduced)' : 'approve order',
        `order #${o.id} ${SUPPLIERS[o.sup].name}`,
        () => decideOrder(o.id, { action: 'approve', items, standing: null, note: reduce ? 'Less is enough' : '' }),
      );
      if (ok?.ok) approved.push(items ? { ...o, items } : o);
    }
  }
  clock(today, '08:30');
  for (const o of approved)
    await act('gm', 'mark order sent', `order #${o.id} to ${SUPPLIERS[o.sup].name}`, () =>
      sentToSupplier(o.id, null, 'Called the supplier'),
    );
  return approved;
}

async function requestsAndCosts(d: number) {
  clock(today, '10:00');
  // The GM sends on to the owner any request estimated at the major amount (₹5,000) or more: a few food requests (₹2,000
  // to ₹7,500), nearly every operational one (₹5,000 to ₹45,000). Marked done, an operational one posts what it cost
  // (still owed to whoever did the work); one at the major amount waits for the owner, who approves it. Food comes in on a
  // supplier order, so nothing is spent on the request itself.
  const reqs = [
    {
      by: 'chef' as Role,
      kind: 'food',
      title: pick(['More basmati for the weekend', 'Extra ghee', 'Fresh herbs for the new menu']),
      estimate: String(int(8, 30) * 250),
    },
    {
      by: 'receiver' as Role,
      kind: 'operational',
      title: pick(['Gas cylinder refill', 'New mop and bucket', 'Freezer repair call-out', 'Generator service']),
      estimate: String(int(20, 180) * 250),
    },
  ];
  for (const r of reqs.slice(0, d % 2 === 0 ? 2 : 1)) {
    const sent: any = await act(r.by, 'send request', `${r.kind}: ${r.title} (est. ${rs(Number(r.estimate))})`, () =>
      sendRequest({ kind: r.kind as any, title: r.title, details: '', estimate: r.estimate, neededBy: today }),
    );
    if (!sent?.ok) continue;
    clock(today, '10:20');
    if (Number(r.estimate) >= MAJOR) {
      await act('gm', 'escalate request', `#${sent.id} ${r.title}`, () =>
        decideRequest(sent.id, 'escalate', 'Big spend'),
      );
      const yes = rand() < 0.75;
      await act('owner', yes ? 'approve request' : 'reject request', `#${sent.id} ${r.title}`, () =>
        decideRequest(sent.id, yes ? 'approve' : 'reject', yes ? '' : 'Not this month'),
      );
    } else {
      await act('gm', 'approve request', `#${sent.id} ${r.title}`, () => decideRequest(sent.id, 'approve', ''));
    }
    clock(today, '16:00');
    const st = await serviceSelect<{ status: string }>(`requests?select=status&id=eq.${sent.id}`);
    if (st[0]?.status === 'approved') {
      const fd = new FormData();
      for (const [k, x] of Object.entries(
        r.kind === 'food'
          ? { id: String(sent.id), spent: 'no', note: 'Sorted' }
          : { id: String(sent.id), spent: 'yes', actual: r.estimate, paidBy: 'accrued', head: '6300', note: 'Sorted' },
      ))
        fd.set(k, x);
      const doneRes: any = await act(
        r.by,
        'mark request done',
        `#${sent.id} ${r.title}${r.kind === 'food' ? '' : `, cost ${rs(Number(r.estimate))} still owed`}`,
        () => markRequestDone(fd),
      );
      if (doneRes?.ok && doneRes.status === 'proposed') {
        const [c] = await serviceSelect<{ id: number }>(`costs?select=id&request_id=eq.${sent.id}`);
        if (c)
          await act('owner', 'approve request cost', `cost #${c.id} ${r.title}`, () => judgeCost(c.id, true, '', null));
      }
    }
    clock(today, '10:00');
  }
  clock(today, '15:00');
  const costs = [
    ['diesel 4800 bank', 'Diesel', '4800', '6100'],
    ['generator diesel 3650 cash', 'Diesel', '3650', '6100'],
    ['cleaning supplies 1250 cash', 'Cleaning supplies', '1250', '6800'],
  ];
  const [line, what, amount, head] = pick(costs);
  const paidBy = line.includes('cash') && (await till()) > Number(amount) + 3_000 ? 'cash' : 'bank';
  const c: any = await act('gm', 'send cost', `${what} ${rs(Number(amount))} (${paidBy})`, () =>
    sendCost({ line: `${line} ${today}`, what, amount, head, headSource: 'words', paidBy } as any),
  );
  if (c?.ok) {
    const [row] = await serviceSelect<{ id: number }>(
      `costs?select=id&outlet_id=eq.${outlet}&status=eq.proposed&order=id.desc&limit=1`,
    );
    if (row) {
      clock(today, '15:30');
      await act('owner', 'approve cost', `cost #${row.id} ${what}`, () => judgeCost(row.id, true, '', null));
    }
  }
}

async function receivingDay(
  d: number,
  approved: { id: number; sup: SupKey; items: { item: string; qty: string }[] }[],
) {
  const target = int(BILLS_MIN, BILLS_MAX);
  let made = 0;
  const times = [
    '09:05',
    '09:40',
    '10:15',
    '10:50',
    '11:20',
    '11:55',
    '12:30',
    '13:05',
    '13:40',
    '14:15',
    '14:50',
    '15:25',
    '16:00',
    '16:35',
    '17:10',
    '17:45',
  ];
  const at = () => times[Math.min(times.length - 1, Math.floor((made / target) * times.length))]!;

  // One order doesn't come; the GM says so.
  let skip: number | null = null;
  if (approved.length > 2 && rand() < 0.6) skip = approved[approved.length - 1]!.id;

  // Deliveries against the morning's orders.
  for (const o of approved) {
    if (o.id === skip) continue;
    clock(today, at());
    const special = rand();
    const drift: [number, number] = special < 0.12 ? [0.11, 0.14] : special < 0.17 ? [0.17, 0.22] : [-0.03, 0.05];
    const lines = o.items.map(({ item, qty }) => {
      const base = lastPrice.get(`${o.sup}|${item}`)!;
      const short = rand() < 0.15;
      return [
        item,
        short ? Math.max(1, Number(qty) - 1) : Number(qty),
        round(base * (1 + drift[0] + rand() * (drift[1] - drift[0]))),
      ] as [string, number, number];
    });
    await receive({
      by: pick(['receiver', 'receiver2'] as Role[]),
      sup: o.sup,
      lines,
      orderId: o.id,
      scenario: drift[0] > 0.15 ? 'price +17-22%' : drift[0] > 0.1 ? 'price +11-14%' : 'order delivery',
    });
    made++;
  }
  if (skip) {
    clock(today, '17:30');
    await act('gm', "mark order didn't come", `order #${skip}`, () => didntCome(skip!, 'Supplier says tomorrow'));
  }

  // The planned odd cases, one each day.
  clock(today, at());
  const prev = usedInvoices.length ? pick(usedInvoices) : null;
  if (prev) {
    const dup = await receive({
      by: 'receiver',
      sup: prev.sup,
      lines: [lineFor(prev.sup)],
      invoice: prev.invoice,
      scenario: 'duplicate invoice',
    });
    made++;
    if (dup.r?.kind === 'posted')
      finding(
        'high',
        'A duplicate invoice number was posted',
        `${SUPPLIERS[prev.sup].name} ${prev.invoice} on ${today}`,
      );
    if (dup.r?.kind === 'checked' && d % 2 === 0) {
      await receive({
        by: 'receiver',
        sup: prev.sup,
        lines: [lineFor(prev.sup)],
        invoice: prev.invoice,
        scenario: 'duplicate, "it\'s a different bill"',
        duplicateOverride: true,
      });
      made++;
    }
  }
  clock(today, at());
  await receive({
    by: 'receiver2',
    sup: pick(['veg', 'meat'] as SupKey[]),
    lines: [lineFor('veg')].map(() => lineFor('meat')),
    photos: ['bill_photo'],
    scenario: 'no goods photo',
  });
  made++;
  clock(today, at());
  await receive({
    by: 'receiver',
    sup: 'veg',
    lines: [lineFor('veg')],
    billDate: plusDays(today, -10),
    scenario: 'paper dated 10 days ago',
  });
  made++;
  clock(today, at());
  // 16 to 24 bags of basmati (₹46,400 or more): over the ₹25,000 no-order limit, and over Friday's raised ₹40,000 too.
  await receive({
    by: 'receiver2',
    sup: 'dry',
    lines: [[RICE, int(16, 24), round(lastPrice.get(`dry|${RICE}`)!)]],
    scenario: 'big bill, no order',
  });
  made++;
  if (d % 3 === 1) {
    clock(today, at());
    const lines = [lineFor('drinks'), lineFor('drinks')];
    await receive({
      by: 'receiver',
      sup: 'drinks',
      lines,
      typedTotal: totalOf(lines) + 500,
      scenario: 'typed total ≠ lines',
    });
    made++;
  }

  // A burst: eight small bills submitted at the same moment.
  clock(today, '12:45');
  const burstPlans: BillPlan[] = Array.from({ length: 8 }, () => {
    const sup = pick(['veg', 'dairy', 'fish', 'meat', 'drinks'] as SupKey[]);
    return {
      by: 'receiver' as Role,
      sup,
      lines: [lineFor(sup, [-0.02, 0.03], [1, 4])],
      scenario: 'burst',
      mode: 'credit' as const,
    };
  });
  const cashRoom = await till();
  let spend = 0;
  for (const p of burstPlans)
    if (rand() < 0.3 && cashRoom - spend - totalOf(p.lines) > 3_000) {
      p.mode = 'cash';
      spend += totalOf(p.lines);
    }
  const b = await burst('receiver2', burstPlans);
  made += b.total;

  // The rest of the day: everyday bills with no order, some paid from the till.
  while (made < target) {
    clock(today, at());
    const sup = pick(SUP_KEYS.filter((k) => k !== 'dry'));
    const n = sup === 'gas' ? 1 : int(1, 3);
    const lines = Array.from({ length: n }, () =>
      lineFor(sup, [-0.03, 0.04], sup === 'drinks' ? [1, 5] : [1, 8]),
    ).filter((l, i, a) => a.findIndex((x) => x[0] === l[0]) === i);
    // An everyday bill stays clearly under the ₹25,000 no-order limit: three vegetables at full quantities could reach
    // about ₹31,000 and go to the owner. One that big has every quantity scaled down to fit ₹20,000.
    const cap = NO_ORDER_LIMIT * 0.8,
      total = totalOf(lines);
    if (total > cap) for (const l of lines) l[1] = Math.max(1, Math.floor((l[1] * cap) / total));
    await receive({
      by: pick(['receiver', 'receiver2'] as Role[]),
      sup,
      lines,
      mode: await cashIfAffordable(totalOf(lines), rand() < 0.3),
      scenario: 'normal',
    });
    made++;
  }
  return made;
}

async function payments(d: number) {
  clock(today, '16:30');
  await as(P.owner);
  const due = (await dues(P.owner.id, outlet)).filter((x) => x.outstanding > 0 && x.due_date && x.due_date <= today);
  const bySup = new Map<string, typeof due>();
  for (const x of due) bySup.set(x.supplier_id, [...(bySup.get(x.supplier_id) ?? []), x]);
  let ref = 0;
  for (const [sup, rows] of bySup) {
    const partial = rand() < 0.15;
    const allocations = rows.map((r, i) => ({
      documentId: r.document_id,
      amount: typed(partial && i === 0 ? Math.floor(r.outstanding / 2) : r.outstanding),
    }));
    const total = allocations.reduce((t, a) => t + Number(a.amount), 0);
    const method = total < 2000 && rand() < 0.5 && (await till()) > total + 3_000 ? 'cash' : 'bank';
    const fd = new FormData();
    fd.set('key', randomUUID());
    fd.set('supplierId', sup);
    fd.set('method', method);
    fd.set('reference', `NEFT/${today.replace(/-/g, '')}-${++ref}`);
    fd.set('allocations', JSON.stringify(allocations));
    if (method === 'bank') fd.set('proof', photo('transfer.png'));
    await act(
      'owner',
      partial ? 'pay supplier (part)' : 'pay supplier',
      `${rows[0]!.supplierName}: ${rows.length} bill(s), ${rs(total)} by ${method}`,
      () => paySupplier(fd),
    );
  }
  // Wednesday: the same payment sent twice at once (a double tap) must post once; paying more than is owed is refused.
  if (d === 2) {
    const open = (await dues(P.owner.id, outlet)).filter((x) => x.outstanding > 0);
    const target = open[0];
    if (target) {
      const key = randomUUID();
      const mk = () => {
        const fd = new FormData();
        fd.set('key', key);
        fd.set('supplierId', target.supplier_id);
        fd.set('method', 'bank');
        fd.set('reference', 'NEFT/DOUBLE-TAP');
        fd.set('allocations', JSON.stringify([{ documentId: target.document_id, amount: typed(target.outstanding) }]));
        fd.set('proof', photo('transfer.png'));
        return fd;
      };
      await as(P.owner);
      const t0 = performance.now();
      const both = await Promise.allSettled([paySupplier(mk()), paySupplier(mk())]);
      const posted = await serviceSelect<{ id: number }>(
        `documents?select=id&outlet_id=eq.${outlet}&doc_type=eq.payment&reference=eq.NEFT/DOUBLE-TAP`,
      ).catch(() => [] as { id: number }[]);
      const after = (await dues(P.owner.id, outlet)).find((x) => x.document_id === target.document_id);
      const ok = (after?.paid_kobo ?? 0) <= target.amount_kobo;
      LOG.push({
        seq: LOG.length + 1,
        day: DAYNAME[dayIx]!,
        date: today,
        time: nowHm,
        role: 'owner',
        who: P.owner.name,
        action: 'pay supplier (double tap)',
        detail: `same payment sent twice at once, ${formatRupees(target.outstanding)}`,
        outcome: `${both.map((b) => (b.status === 'fulfilled' ? summarize(b.value).outcome : 'error')).join(' / ')}; paid on bill ${formatRupees(after?.paid_kobo ?? 0)} of ${formatRupees(target.amount_kobo)}${posted.length ? `; ${posted.length} payment document(s)` : ''}`,
        ok,
        expected: 'ok',
        ms: Math.round(performance.now() - t0),
        ...(ok ? {} : { flag: 'crash' }),
      });
      if (!ok)
        finding('high', 'A double-tapped payment paid twice', `${target.supplierName} bill ${target.document_id}`);
      const answers = both.map((b) =>
        b.status === 'fulfilled'
          ? summarize(b.value).outcome
          : `ERROR: ${String((b.reason as Error)?.message ?? b.reason)}`,
      );
      const plain =
        answers.filter((a) => /already recorded/i.test(a)).length === 1 &&
        !answers.some((a) => /duplicate key|ERROR|violates/i.test(a));
      CHECKS.push({
        date: today,
        check: 'Double-tapped payment: one posts, the other gets a plain answer',
        ok: plain,
        detail: answers.join(' / '),
      });
      if (!plain) finding('low', 'A double-tapped payment showed a raw error', answers.join(' / '));
    }
    const another = (await dues(P.owner.id, outlet)).find((x) => x.outstanding > 0);
    if (another) {
      const fd = new FormData();
      fd.set('key', randomUUID());
      fd.set('supplierId', another.supplier_id);
      fd.set('method', 'bank');
      fd.set('reference', 'NEFT/OVERPAY');
      fd.set(
        'allocations',
        JSON.stringify([{ documentId: another.document_id, amount: typed(another.outstanding + 500_000) }]),
      );
      fd.set('proof', photo('transfer.png'));
      await act('owner', 'pay more than owed', `${another.supplierName}: ₹5,000 over`, () => paySupplier(fd), 'refuse');
    }
  }
}

async function probes(d: number) {
  clock(today, '18:00');
  const list: [Role, string, () => Promise<unknown>][] = [
    ['receiver', 'close the day', () => closeTheDay(today)],
    [
      'chef',
      'pay a supplier',
      async () => {
        const fd = new FormData();
        fd.set('key', randomUUID());
        fd.set('supplierId', S.veg);
        fd.set('method', 'bank');
        fd.set('reference', 'X');
        fd.set('allocations', '[]');
        return paySupplier(fd);
      },
    ],
    ['gm', 'unlock a day', () => unlockTheDay(plusDays(today, -1), 'Want to fix something')],
    ['receiver2', 'reconcile the bank', () => saveBankBalance(today, '1', '')],
    [
      'accountant',
      'decide an order',
      () => decideOrder(1, { action: 'approve', items: null, standing: null, note: '' }),
    ],
    ['chef', 'add a person', () => newPerson('Intruder', 'gm', [], '', INTRUDER_PHONE, 'IN')],
    ['gm', 'change the limits', () => proposeLimits('policy-sim-x', plusDays(today, 400), {}, '')],
    ['receiver', 'approve a cost', () => judgeCost(1, true, '', null)],
    ['chef', 'enter a card settlement', () => enterSettlement(plusDays(today, -1), '1', '0', 'X')],
    ['receiver2', 'approve a supplier', () => judgeSupplier(S.veg, true, '')],
  ];
  for (const [role, what, run] of [list[(2 * d) % list.length]!, list[(2 * d + 1) % list.length]!])
    await act(role, `try to ${what}`, 'role check: should be refused', run as () => Promise<unknown>, 'refuse');
}

async function admin(d: number) {
  if (d === 1) {
    clock(today, '11:00');
    const r: any = await act('gm', 'propose supplier', 'Koliwada Ice (ice, cash)', () =>
      proposeSupplier({ name: 'Koliwada Ice', phone: '+919820000099', contact: 'Iqbal', supplies: 'Ice', terms: '0' }),
    );
    const [row] = await serviceSelect<{ id: string }>(
      `suppliers?select=id&outlet_id=eq.${outlet}&name=eq.Koliwada%20Ice`,
    );
    if (row) await act('owner', 'approve supplier', 'Koliwada Ice', () => judgeSupplier(row.id, true, ''));
    else if (r) finding('medium', 'A proposed supplier could not be found afterwards', JSON.stringify(r).slice(0, 120));
  }
  if (d === 2) {
    clock(today, '11:30');
    await act('owner', 'add a person', 'Sunil, weekend receiver', () =>
      newPerson(COVER.name, 'staff', ['receiving'], '', COVER.phone, 'IN'),
    );
  }
  if (d === 3) {
    clock(today, '17:00');
    const inTill = await till();
    const big = Math.ceil((inTill + 10_000) / 100) * 100;
    const r = await receive({
      by: 'receiver',
      sup: 'meat',
      lines: [['Mutton (kg)', 1, big]],
      mode: 'cash',
      scenario: `cash bill bigger than the till (${rs(inTill)} in it)`,
    });
    const reasons: string[] = r.r?.outcome?.reasons ?? [];
    const named =
      r.r?.kind === 'exception' &&
      r.r?.assignedRole === 'owner' &&
      reasons.some((x) => /in cash, but the cash counter should hold only/.test(x));
    CHECKS.push({
      date: today,
      check: 'Cash bill bigger than the till goes to the owner, saying so',
      ok: named,
      detail: `${r.r?.kind ?? 'error'} → ${r.r?.assignedRole ?? '-'}: ${reasons.join('; ')}`,
    });
    if (r.r?.kind === 'posted')
      finding(
        'medium',
        'A cash bill bigger than the cash in the till was accepted',
        `${rs(big)} paid from a till the books say holds ${rs(inTill)}; the expected cash goes negative with no warning`,
      );
    else if (!named)
      finding(
        'medium',
        'A cash bill bigger than the till was stopped without saying the till is short',
        `${r.r?.kind}: ${reasons.join('; ')}`,
      );
    // Told the till is short, the owner sends it back to be paid by bank instead.
    const probeX = (await openExceptions()).find((x) => x.document_id === r.documentId);
    if (probeX) {
      await act('owner', 'reject stopped bill', `exception #${probeX.id} (cash bill bigger than the till)`, () =>
        resolveException(
          probeX.id,
          'reject',
          'Not enough cash in the till. Put it on credit and I will pay by transfer.',
        ),
      );
      const b = BILLS.slice()
        .reverse()
        .find((bb) => bb.outcome.startsWith('stopped') && !bb.resolvedBy);
      if (b) b.resolvedBy = `${P.owner.name}: reject`;
    }
    await resolveAllExceptions('overspend probe');

    // Cash going out bigger than the till. A cost from the GM: the owner is warned, and approving it needs a word on
    // where the cash came from. Then, with the till short, a cash payment to a supplier needs the same word.
    clock(today, '17:15');
    const inTill2 = await till();
    const over = Math.ceil((Math.max(0, inTill2) + 2_000) / 100) * 100;
    const costLine = `generator repair ${over} cash ${today}`;
    await act('gm', 'send cost', `Generator repair ${rs(over)} (cash, till holds ${rs(inTill2)})`, () =>
      sendCost({
        line: costLine,
        what: 'Generator repair',
        amount: String(over),
        head: '6300',
        headSource: 'words',
        paidBy: 'cash',
      }),
    );
    await as(P.owner);
    const warned = (await notices(P.owner.id, outlet)).some((n: any) =>
      /Generator repair.*more than the cash counter holds now/.test(`${n.title} ${n.body ?? ''}`),
    );
    const [gc] = await serviceSelect<{ id: number }>(
      `costs?select=id&outlet_id=eq.${outlet}&line=eq.${encodeURIComponent(costLine)}`,
    );
    const tillAnswers: string[] = [];
    let tillOk = warned && !!gc;
    if (gc) {
      const a1: any = await act(
        'owner',
        'approve cash cost bigger than the till, no note',
        `cost #${gc.id}`,
        () => judgeCost(gc.id, true, '', null),
        'refuse',
      );
      const a2: any = await act(
        'owner',
        'approve it, saying where the cash came from',
        `cost #${gc.id}: from today's takings`,
        () => judgeCost(gc.id, true, "From today's takings", null),
      );
      const [kept] = await serviceSelect<{ till_note: string | null }>(`costs?select=till_note&id=eq.${gc.id}`);
      tillAnswers.push(
        `cost: ${a1?.till ? 'asked' : 'not asked'} / ${a2?.ok ? 'posted' : a2?.message} / note "${kept?.till_note ?? ''}"`,
      );
      tillOk &&= !!a1?.till && !!a2?.ok && kept?.till_note === "From today's takings";
    }
    const small = (await dues(P.owner.id, outlet))
      .filter((x) => x.outstanding > 0 && x.outstanding <= 600_000)
      .sort((x, y) => x.outstanding - y.outstanding)[0];
    if (small) {
      const key = randomUUID();
      const mk = (note: string) => {
        const fd = new FormData();
        fd.set('key', key);
        fd.set('supplierId', small.supplier_id);
        fd.set('method', 'cash');
        fd.set('reference', 'Cash to the driver');
        fd.set('allocations', JSON.stringify([{ documentId: small.document_id, amount: typed(small.outstanding) }]));
        if (note) fd.set('tillNote', note);
        return fd;
      };
      const amt = formatRupees(small.outstanding);
      const p1: any = await act(
        'owner',
        'pay in cash with the till short, no note',
        `${small.supplierName}: ${amt} (till ${rs(await till())})`,
        () => paySupplier(mk('')),
        'refuse',
      );
      const p2: any = await act(
        'owner',
        'pay it, saying where the cash came from',
        `${small.supplierName}: ${amt}, from today's takings`,
        () => paySupplier(mk("From today's takings")),
      );
      const [kept] = await serviceSelect<{ till_note: string | null }>(
        `documents?select=till_note&doc_key=eq.pay:${key}`,
      );
      tillAnswers.push(
        `payment: ${p1?.till ? 'asked' : 'not asked'} / ${p2?.ok ? 'posted' : p2?.message} / note "${kept?.till_note ?? ''}"`,
      );
      tillOk &&= !!p1?.till && !!p2?.ok && kept?.till_note === "From today's takings";
    } else tillAnswers.push('payment: no open bill of ₹6,000 or less to pay in cash');
    CHECKS.push({
      date: today,
      check: 'Cash payout bigger than the till asks the owner where the cash came from, and keeps their answer',
      ok: tillOk,
      detail: `${warned ? 'owner warned' : 'owner NOT warned'}; ${tillAnswers.join('; ')}`,
    });
    if (!tillOk)
      finding('medium', 'Cash going out bigger than the till was not handled as expected', tillAnswers.join('; '));

    clock(today, '12:00');
    const version = `policy-9.${int(100, 999)}`;
    // Starts tomorrow by the business date in India time (the database used to check its own UTC calendar instead).
    // Written as the owner would type it, with Indian grouping: ₹40,000.
    const raised = moneyParts(RAISED_NO_ORDER_LIMIT * 100).whole;
    await act('owner', 'propose limits', `no-order limit ${rs(RAISED_NO_ORDER_LIMIT)} from tomorrow`, () =>
      proposeLimits(version, plusDays(today, 1), { noOrderLimit: raised }, 'Bulk rice and oil buys are routine'),
    );
    await act(
      'owner',
      'propose limits starting yesterday',
      'must start today or later',
      () => proposeLimits(`policy-9.${int(1000, 9999)}`, plusDays(today, -1), { noOrderLimit: raised }, 'Backdated'),
      'refuse',
    );
    await act('owner', 'sign own limits again', version, () => signLimits(version), 'refuse');
    await act('accountant', 'sign limits', version, () => signLimits(version));
  }
  if (d === 6) {
    clock(today, '14:00');
    // Reconciliation: bank balance from the books, the week's statement, and supplier statements.
    await as(P.accountant);
    const tb = await trialBalance({ personId: P.accountant.id }, outlet);
    const bank = tb.find((r: any) => r.account_code === '1020');
    // In paise, typed as the bank app shows it (never "12345.5", which the app rightly refuses as unclear).
    const bookBank = bank ? bank.debit_kobo - bank.credit_kobo : 0;
    await act('accountant', 'save bank balance', `${formatRupees(bookBank)} (from the bank app)`, () =>
      saveBankBalance(today, typed(bookBank), ''),
    );
    const view = await bankView(P.accountant.id, outlet);
    const pays = view.uncleared.slice(0, 12);
    // The statement as an Indian bank exports it: dd/mm/yyyy, amounts in Indian grouping with both paise digits.
    const csv = [
      'Date,Description,Amount,Reference',
      ...pays.map(
        (p: any, i: number) =>
          `${p.business_date.split('-').reverse().join('/')},NEFT to supplier,"-${printed(p.amount_kobo)}",SIM-${i}`,
      ),
      `${today.split('-').reverse().join('/')},POS charges,"-215.00",SIM-FEES`,
    ].join('\n');
    await act('accountant', 'paste bank statement', `${pays.length + 1} lines`, () => pasteStatement(csv));
    const v2 = await bankView(P.accountant.id, outlet);
    for (const [i, p] of pays.entries()) {
      const line = v2.lines.find((l: any) => l.reference === `SIM-${i}`);
      if (line)
        await act('accountant', 'match statement line', `SIM-${i} ↔ payment #${p.id}`, () =>
          matchStatementLine(line.id, p.id),
        );
    }
    await act('accountant', 'paste the same statement again', 'should add nothing', () => pasteStatement(csv));
    const bal = await supplierBalances({ personId: P.owner.id }, outlet);
    for (const b of bal.slice(0, 4) as any[]) {
      const diff = rand() < 0.3 ? 500 : 0;
      const stated = b.owed_kobo + diff * 100;
      await act(
        'accountant',
        'save supplier statement',
        `${b.name ?? b.supplier_id}: ${formatRupees(stated)}${diff ? ` (${rs(diff)} more than the books)` : ''}`,
        () => saveSupplierStatement(b.supplier_id, today, typed(stated), 'Statement from the supplier'),
      );
    }
    // A correction: the accountant proposes, the owner approves.
    const lines = [
      { account: '6800', supplierId: '', debit: '500', credit: '' },
      { account: '1000', supplierId: '', debit: '', credit: '500' },
    ];
    await act('accountant', 'propose adjustment', 'Cleaning bought from the till, missed on Thursday, ₹500', () =>
      propose('Cleaning bought from the till, missed on Thursday', lines as any),
    );
    const [adj] = await serviceSelect<{ id: number }>(
      `adjustment_requests?select=id&outlet_id=eq.${outlet}&order=id.desc&limit=1`,
    );
    if (adj) {
      await act('accountant', 'approve own adjustment', `#${adj.id}`, () => decide(adj.id, true, ''), 'refuse');
      await act('owner', 'approve adjustment', `#${adj.id}`, () => decide(adj.id, true, ''));
    }
  }
}

async function askAssistant() {
  clock(today, '21:00');
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'kanjo-test-key';
  const question = pick(['Anything waiting for me?', 'How did we do today?', 'Who do we owe money to?']);
  await act('owner', ASSISTANT_NAME, question, async () => {
    const res = await askRoute(
      new Request('http://localhost:3000/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({ question, history: [] }),
      }),
    );
    const text = await res.text();
    const events = text
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string });
    return { ok: res.ok && events.at(-1)?.type === 'done', message: `HTTP ${res.status}, ${events.length} events` };
  });
  if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = before;
}

async function closeDay(date: string, d: number, at: { date: string; hm: string }) {
  clock(at.date, at.hm);
  // The day's sales in rupees. Menu prices carry 5% GST on top (CGST 2.5% and SGST 2.5%, the outlet being in
  // Maharashtra), worked out after any discount; service charge is off. Guests pay by card, UPI (counted with
  // transfers) or cash, so the payments add up to gross less discounts, and the GST is 5/105 of that.
  const gross = int(90, 240) * 1_000;
  const discounts = round(gross * 0.02, 50);
  const net = gross - discounts; // the bills total: what guests paid, GST in it
  const gst = Math.round((net * 100 * 5) / 105); // paise
  const sgst = Math.floor(gst / 2),
    cgst = gst - sgst; // the odd paisa to CGST, as the app splits a GST line
  const card = round(net * (0.25 + rand() * 0.1), 50);
  const upi = round(net * 0.45, 50);
  const cash = net - card - upi;
  const rupay = round(card * 0.3, 50),
    paytm = round(upi * 0.25, 50);
  const voids = Array.from({ length: int(0, 2) }, () => ({
    item: pick(['Butter chicken', 'Paneer tikka', 'Dal makhani', 'Masala chaas']),
    amount: int(3, 9) * 50,
  }));
  const covers = int(60, 180),
    bills = int(40, 140);
  // The day-end report as the POS prints it and the GM pastes it: GST as two lines, card and UPI split by network and
  // app (the parser adds repeated tax, card and UPI lines), net sales (never read as a field) and the voids.
  const raw = [
    OUTLET.toUpperCase(),
    `Day end report, business date ${date.split('-').reverse().join('/')}`,
    '----------------------------------------',
    `Gross sales                  ${printed(gross * 100)}`,
    `Discounts                    ${printed(discounts * 100)}`,
    `Net sales                    ${printed(net * 100)}`,
    `CGST @ 2.5%                  ${printed(cgst)}`,
    `SGST @ 2.5%                  ${printed(sgst)}`,
    `Covers                       ${covers}`,
    `Bills                        ${bills}`,
    `Card - Visa / Mastercard     ${printed((card - rupay) * 100)}`,
    `Card - RuPay                 ${printed(rupay * 100)}`,
    `UPI - Google Pay / PhonePe   ${printed((upi - paytm) * 100)}`,
    `UPI - Paytm                  ${printed(paytm * 100)}`,
    `Cash                         ${printed(cash * 100)}`,
    ...voids.map((v) => `Void: ${v.item.padEnd(22)} ${printed(v.amount * 100)}`),
    '----------------------------------------',
  ].join('\n');
  // The screen reads the pasted report with the app's own parser; a misread is a finding (the GM checks every field
  // and types the right figure, as the sim does below).
  const read = parsePosText(raw);
  const want = {
    gross: gross * 100,
    discounts: discounts * 100,
    taxesAndService: gst,
    cgst,
    sgst,
    covers,
    bills,
    card: card * 100,
    cash: cash * 100,
    transfer: upi * 100,
    upi: upi * 100,
    guestCredit: null,
  };
  const misread = (Object.keys(want) as (keyof typeof want)[]).filter((k) => read.fields[k] !== want[k]);
  const voidsRead =
    read.voids.length === voids.length &&
    read.voids.every((v, i) => v.item === voids[i]!.item && v.amount === voids[i]!.amount * 100);
  if (misread.length || !voidsRead)
    finding(
      'medium',
      'The pasted POS report did not read as printed',
      `${date}: ${misread.map((k) => `${k} read as ${read.fields[k]}, printed ${want[k]}`).join('; ')}${voidsRead ? '' : `; voids read as ${JSON.stringify(read.voids)}`}`,
    );
  const input = {
    source: 'paste',
    raw,
    gross: grouped(gross * 100),
    discounts: grouped(discounts * 100),
    cgst: grouped(cgst),
    sgst: grouped(sgst),
    vat: '',
    service: '',
    covers: String(covers),
    bills: String(bills),
    card: grouped(card * 100),
    cash: grouped(cash * 100),
    upi: grouped(upi * 100),
    transfer: '',
    guestCredit: '',
    voids: voids.map((v) => ({ item: v.item, amount: grouped(v.amount * 100) })),
  };
  CLOSES[date] = { gross, net, card, cash, transfer: upi, voids: voids.length };

  await act(
    'gm',
    'enter sales report',
    `${date}: gross ${rs(gross)}, GST ${formatRupees(gst)}, card ${rs(card)}, UPI ${rs(upi)}, cash ${rs(cash)}, ${voids.length} void(s) (pasted)`,
    async () => {
      const fd = new FormData();
      fd.set('input', JSON.stringify(input));
      fd.set('date', date);
      return saveSalesReport(fd);
    },
  );
  await as(P.gm);
  const state = await closeState(P.gm.id, outlet, date);
  for (const v of (state.voids ?? []).filter((x) => x.kind === 'report' && x.status === 'unexplained'))
    await act('gm', 'give void reason', v.item, () =>
      giveVoidReason(v.ref, pick(['Guest sent it back, cold', 'Wrong order keyed', 'Kitchen ran out'])),
    );
  await act('gm', 'enter card slip', rs(card), () => saveSlip(date, String(card)));
  const expected = await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: date });
  // Most of the cash goes to the bank in hundreds, leaving ₹5,000 in the till for change.
  const bankIt = Math.max(
    0,
    Math.min(Math.floor((cash * 0.7) / 100) * 100, Math.floor((expected / 100 - 5_000) / 100) * 100),
  );
  if (bankIt > 0)
    await act('gm', 'enter banking', `${rs(bankIt)} to the bank`, () =>
      saveBanking(date, String(bankIt), `DEP-${date.replace(/-/g, '')}`),
    );
  const expected2 = await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: date });
  const off = COUNT_PLAN[d]!;
  if (expected2 < 0)
    finding(
      'medium',
      'The till went below zero in the books',
      `${date}: expected cash ${formatRupees(expected2)} at the count`,
    );
  const counted = expected2 + off * 100; // paise, typed with both paise digits when there are any
  const count: any = await act(
    'gm',
    'count the cash (blind)',
    `counted ${formatRupees(counted)} (${off === 0 ? 'exact' : off > 0 ? `${rs(off)} over` : `${rs(-off)} short`})`,
    () => saveCount(date, typed(counted)),
  );
  CLOSES[date]!.cashExpected = expected2 / 100;
  CLOSES[date]!.cashCounted = counted / 100;
  CLOSES[date]!.difference = count?.difference !== undefined ? count.difference / 100 : off;
  if (Math.abs(off) > CASH_TOLERANCE)
    await act(
      'gm',
      'explain cash difference',
      off < 0 ? 'Change given wrongly at the bar' : 'Tip left in the till',
      () => saveCashNote(date, off < 0 ? 'Change given wrongly at the bar' : 'Tip left in the till'),
    );
  if (Math.abs(off) > CASH_GM_LIMIT) {
    await act('gm', 'approve big cash difference', 'GM tries', () => approveCashDifference(date), 'refuse');
    await act('owner', 'approve cash difference', `${rs(-off)} short`, () => approveCashDifference(date));
  }
  await resolveAllExceptions('before close');
  await as(P.gm);
  const gates = (await closeState(P.gm.id, outlet, date)).gates;
  const closed: any = await act(
    'gm',
    'close the day',
    `${date}${at.date !== date ? ` (next morning, ${at.hm})` : ''}`,
    () => closeTheDay(date),
  );
  CLOSES[date]!.gatesBefore = gates.filter((g: any) => !g.ok).map((g: any) => g.key);
  CLOSES[date]!.closed = !!closed?.ok;
  CLOSES[date]!.closedAt = `${at.date} ${at.hm}`;
  if (closed?.ok && d === 0) {
    await act('gm', 'close the day again', date, () => closeTheDay(date), 'refuse');
    await act('gm', 'count the cash again after closing', date, () => saveCount(date, '1000'), 'refuse');
    // Late paper on credit still goes into its own day until the 11:00 lock.
    const entriesOn = async (day: string) =>
      serviceSelect<{ id: number; linked_business_date: string | null }>(
        `journal_entries?select=id,linked_business_date&outlet_id=eq.${outlet}&business_date=eq.${day}&entry_type=eq.purchase`,
      );
    const cashThrough = async (day: string) =>
      serviceRpc<number>('cash_balance', { p_outlet: outlet, p_through: day }).catch(() => null);
    const before = (await entriesOn(date)).length;
    const late: any = await act(
      'receiver',
      'receive bill on a closed day (credit)',
      date,
      async () => {
        const spec = {
          by: P.receiver,
          supplierId: S.veg,
          invoice: `EDGE-CLOSED-${invoiceSeq++}`,
          lines: [lineFor('veg')],
          billDate: date,
        };
        const s = await startBill(spec);
        return submitBill(detailsFor(spec, s.documentId));
      },
      'route',
    );
    const added = (await entriesOn(date)).length - before;
    expectThat(
      'A credit bill after the close goes into its own day (late paper, until the 11:00 lock)',
      late?.kind !== 'posted' || added === 1,
      `${late?.kind ?? 'error'}; purchases added to ${date}: ${added}`,
      'medium',
    );
    // Cash after the count goes to the next day's count, linked back; the closed day's cash stays as counted.
    const next = plusDays(date, 1);
    const cashBefore = await cashThrough(date),
      nextBefore = (await entriesOn(next)).length;
    const lateCash: any = await act(
      'receiver2',
      'receive cash bill on a closed day',
      date,
      async () => {
        const spec = {
          by: P.receiver2,
          supplierId: S.veg,
          invoice: `EDGE-CLOSED-CASH-${invoiceSeq++}`,
          lines: [lineFor('veg', [0, 0.02], [1, 2])],
          billDate: date,
          mode: 'cash' as const,
        };
        const s = await startBill(spec);
        return submitBill(detailsFor(spec, s.documentId));
      },
      'route',
    );
    const nextRows = await entriesOn(next);
    const cashAfter = await cashThrough(date);
    const movedOk =
      lateCash?.kind !== 'posted' ||
      (nextRows.length === nextBefore + 1 &&
        nextRows.at(-1)?.linked_business_date === date &&
        cashAfter === cashBefore);
    expectThat(
      "A cash bill after the close goes to the next day's count, linked back; the closed day's cash stays as counted",
      movedOk,
      `${lateCash?.kind ?? 'error'}; on ${next}: ${nextRows.length - nextBefore} new, linked ${nextRows.at(-1)?.linked_business_date ?? '-'}; ${date} cash ${formatRupees(cashBefore ?? 0)} → ${formatRupees(cashAfter ?? 0)}`,
    );
  }
  if (!closed?.ok) {
    finding(
      'medium',
      `The day ${date} would not close at first`,
      `${closed?.message ?? ''}; open gates: ${CLOSES[date]!.gatesBefore}`,
    );
  }
  return closed;
}

/** Runs one part of the day; if it falls over, that is logged as a finding and the day carries on. */
async function stage<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    const msg = (e as Error).message?.slice(0, 240);
    finding('high', `The ${name} stage failed`, `${today} ${nowHm}: ${msg}`);
    LOG.push({
      seq: LOG.length + 1,
      day: DAYNAME[dayIx]!,
      date: today,
      time: nowHm,
      role: 'owner',
      who: 'simulator',
      action: `${name} stage`,
      detail: 'stage error',
      outcome: `ERROR: ${msg}`,
      ok: false,
      expected: 'ok',
      ms: 0,
      flag: 'crash',
    });
    return undefined;
  }
}

/* ------------------------------------------------------------------ edge cases, from each person's side */

const ORDER_ITEMS = (sup: SupKey) => [{ item: SUPPLIERS[sup].items[0]![0], qty: '2' }];
/** A check that must hold, logged with the evidence. */
function expectThat(check: string, ok: boolean, detail: string, severity: 'high' | 'medium' | 'low' = 'high') {
  CHECKS.push({ date: today, check, ok, detail });
  if (!ok) finding(severity, check, detail);
}

async function edgeCases(d: number) {
  clock(today, '14:30');
  // Receiver: lines that can't be right are refused before anything posts.
  await act(
    'receiver',
    'receive bill with quantity 0',
    `${SUPPLIERS.veg.name}, 0 × Tomatoes`,
    async () => {
      const spec = {
        by: P.receiver,
        supplierId: S.veg,
        invoice: `EDGE-Q0-${invoiceSeq++}`,
        lines: [['Tomatoes (crate)', 0, 900]] as [string, number, number][],
        typedTotal: 900,
      };
      const s = await startBill(spec);
      return submitBill(detailsFor(spec, s.documentId));
    },
    'refuse',
  );
  await act(
    'receiver2',
    'receive bill with no item name',
    `${SUPPLIERS.meat.name}, blank line`,
    async () => {
      const spec = {
        by: P.receiver2,
        supplierId: S.meat,
        invoice: `EDGE-NONAME-${invoiceSeq++}`,
        lines: [['  ', 2, 240]] as [string, number, number][],
      };
      const s = await startBill(spec);
      return submitBill(detailsFor(spec, s.documentId));
    },
    'refuse',
  );
  await act(
    'receiver2',
    'receive bill with a negative price',
    `${SUPPLIERS.drinks.name}, ${formatRupees(-48_000)}`,
    async () => {
      const spec = {
        by: P.receiver2,
        supplierId: S.drinks,
        invoice: `EDGE-NEG-${invoiceSeq++}`,
        lines: [['Soft drinks (crate)', 1, -480]] as [string, number, number][],
        typedTotal: 480,
      };
      const s = await startBill(spec);
      return submitBill(detailsFor(spec, s.documentId));
    },
    'refuse',
  );
  {
    const spec = {
      by: P.receiver,
      supplierId: S.veg,
      invoice: `EDGE-FUT-${invoiceSeq++}`,
      lines: [lineFor('veg')],
      billDate: plusDays(today, 3),
    };
    const r: any = await act(
      'receiver',
      'receive bill dated 3 days ahead',
      `${spec.invoice} dated ${spec.billDate}`,
      async () => {
        const s = await startBill(spec);
        return submitBill(detailsFor(spec, s.documentId));
      },
      'route',
    );
    expectThat(
      'A bill dated in the future is not posted as it stands',
      r?.kind !== 'posted',
      `${r?.kind ?? 'error'}${r?.message ? `: ${r.message}` : ''}`,
      'medium',
    );
  }

  // Receiver: the same paper submitted three times at once (three taps, or two phones) posts once at most.
  {
    const invoice = `EDGE-RACE-${invoiceSeq++}`;
    const lines = [lineFor('fish', [0, 0.02], [1, 3])];
    await as(P.receiver);
    const starts = [];
    for (let i = 0; i < 3; i++) starts.push(await startBill({ by: P.receiver, lines }));
    await as(P.receiver);
    const t0 = performance.now();
    const res = await Promise.allSettled(
      starts.map((st) => submitBill(detailsFor({ by: P.receiver, supplierId: S.fish, invoice, lines }, st.documentId))),
    );
    const kinds = res.map((x) =>
      x.status === 'fulfilled' ? (x.value as any).kind : `ERROR ${String((x.reason as Error)?.message).slice(0, 80)}`,
    );
    const posted = kinds.filter((k) => k === 'posted').length;
    LOG.push({
      seq: LOG.length + 1,
      day: DAYNAME[dayIx]!,
      date: today,
      time: nowHm,
      role: 'receiver',
      who: P.receiver.name,
      action: 'receive same invoice 3 times at once',
      detail: `${SUPPLIERS.fish.name} ${invoice}`,
      outcome: kinds.join(' / '),
      ok: posted <= 1 && !kinds.some((k) => k.startsWith('ERROR')),
      expected: 'ok',
      ms: Math.round(performance.now() - t0),
    });
    expectThat(
      'The same invoice sent 3 times at once posts at most once, with plain answers',
      posted <= 1 && !kinds.some((k) => k.startsWith('ERROR')),
      kinds.join(' / '),
    );
    if (posted === 1) usedInvoices.push({ sup: 'fish', invoice });
  }

  // Chef: an order with nothing in it, an order for yesterday, a request with no real title.
  await act(
    'chef',
    'place an empty order',
    'no items',
    () => placeOrders({ forDate: today, requestId: null, note: '', groups: [{ supplierId: S.veg, items: [] }] }),
    'refuse',
  );
  await act(
    'chef',
    'place an order for yesterday',
    plusDays(today, -1),
    () =>
      placeOrders({
        forDate: plusDays(today, -1),
        requestId: null,
        note: '',
        groups: [{ supplierId: S.veg, items: ORDER_ITEMS('veg') }],
      }),
    'refuse',
  );
  await act(
    'chef',
    'send a request with no real title',
    '"ab"',
    () => sendRequest({ kind: 'food', title: 'ab', details: '', estimate: '500', neededBy: today }),
    'refuse',
  );
  await act(
    'chef',
    'place an order with quantity "lots"',
    SUPPLIERS.dry.name,
    () =>
      placeOrders({
        forDate: today,
        requestId: null,
        note: '',
        groups: [{ supplierId: S.dry, items: [{ item: 'Toor dal (kg)', qty: 'lots' }] }],
      }),
    'refuse',
  );

  // GM: a double tap on Approve decides the order once; deciding it again later is refused.
  {
    const placed: any = await act('chef', 'place order', `${SUPPLIERS.dry.name} (for the double tap)`, () =>
      placeOrders({
        forDate: today,
        requestId: null,
        note: '',
        groups: [{ supplierId: S.dry, items: ORDER_ITEMS('dry') }],
      }),
    );
    const id = placed?.kind === 'sent' ? placed.orders[0]?.id : null;
    if (id) {
      await as(P.gm);
      const both = await Promise.allSettled([
        decideOrder(id, { action: 'approve', items: null, standing: null, note: '' }),
        decideOrder(id, { action: 'reject', items: null, standing: null, note: 'Not needed' }),
      ]);
      const answers = both.map((b) =>
        b.status === 'fulfilled'
          ? summarize(b.value).outcome
          : `ERROR ${String((b.reason as Error)?.message).slice(0, 80)}`,
      );
      const [row] = await serviceSelect<{ status: string }>(`orders?select=status&id=eq.${id}`);
      const oneWon =
        answers.filter((a) => a.startsWith('ok')).length === 1 && !answers.some((a) => a.startsWith('ERROR'));
      expectThat(
        'Approve and Reject tapped at once on one order: one decision stands, the other gets a plain answer',
        oneWon,
        `${answers.join(' / ')} → ${row?.status}`,
      );
      await act(
        'gm',
        'decide an order already decided',
        `order #${id} (${row?.status})`,
        () =>
          decideOrder(id, {
            action: row?.status === 'approved' ? 'reject' : 'approve',
            items: null,
            standing: null,
            note: 'Changed my mind',
          }),
        'refuse',
      );
      await act(
        'receiver',
        'decide an order (staff)',
        `order #${id}`,
        () => decideOrder(id, { action: 'approve', items: null, standing: null, note: '' }),
        'refuse',
      );
      // Approved, it's expected today; it was only for the test, so the GM says it won't come.
      if (row?.status === 'approved')
        await act('gm', "mark order didn't come", `order #${id}`, () => didntCome(id, 'Only a test of the double tap'));
    }
  }

  // GM and the owner: a stopped bill that's already been dealt with can't be dealt with again.
  {
    const [done] = await serviceSelect<{ id: number }>(
      `exceptions?select=id&outlet_id=eq.${outlet}&status=neq.open&order=id.desc&limit=1`,
    );
    if (done) {
      await act(
        'gm',
        'accept a stopped bill already dealt with',
        `exception #${done.id}`,
        () => resolveException(done.id, 'accept', 'Again'),
        'refuse',
      );
      await act(
        'owner',
        'approve a stopped bill already dealt with',
        `exception #${done.id}`,
        () => resolveException(done.id, 'approve', ''),
        'refuse',
      );
    }
  }

  // The owner: an amount that could mean two things ("12.5": ₹12.50 or ₹12,500?) is refused, not guessed.
  {
    await as(P.owner);
    const due = (await dues(P.owner.id, outlet)).find((x) => x.outstanding > 1_250_000);
    if (due) {
      const fd = new FormData();
      fd.set('key', randomUUID());
      fd.set('supplierId', due.supplier_id);
      fd.set('method', 'bank');
      fd.set('reference', 'NEFT/AMBIGUOUS');
      fd.set('allocations', JSON.stringify([{ documentId: due.document_id, amount: '12.5' }]));
      fd.set('proof', photo('transfer.png'));
      await act('owner', 'pay with an amount typed "12.5"', `${due.supplierName}`, () => paySupplier(fd), 'refuse');
    }
  }

  // Accountant: an adjustment that doesn't balance, and one with no reason.
  await act(
    'accountant',
    'propose an adjustment that does not balance',
    '₹500 debit, ₹400 credit',
    () =>
      propose('Does not balance', [
        { account: '6800', supplierId: '', debit: '500', credit: '' },
        { account: '1000', supplierId: '', debit: '', credit: '400' },
      ] as any),
    'refuse',
  );
  await act(
    'accountant',
    'propose an adjustment with no reason',
    'blank reason',
    () =>
      propose('', [
        { account: '6800', supplierId: '', debit: '100', credit: '' },
        { account: '1000', supplierId: '', debit: '', credit: '100' },
      ] as any),
    'refuse',
  );
  await act(
    'gm',
    'propose an adjustment (GM)',
    "not the GM's to do",
    () =>
      propose('GM fixing the books', [
        { account: '6800', supplierId: '', debit: '100', credit: '' },
        { account: '1000', supplierId: '', debit: '', credit: '100' },
      ] as any),
    'refuse',
  );

  // Requests: one the owner turned down can't be marked done.
  if (d === 1 || d === 4) {
    const sent: any = await act('receiver', 'send request', 'operational: New deep freezer (est. ₹45,000)', () =>
      sendRequest({
        kind: 'operational',
        title: 'New deep freezer',
        details: 'The old one is failing',
        estimate: '45000',
        neededBy: plusDays(today, 7),
      }),
    );
    if (sent?.ok) {
      await act('gm', 'escalate request', `#${sent.id} New deep freezer`, () =>
        decideRequest(sent.id, 'escalate', 'Big spend'),
      );
      await act('owner', 'reject request', `#${sent.id} New deep freezer`, () =>
        decideRequest(sent.id, 'reject', 'Next quarter'),
      );
      const fd = new FormData();
      fd.set('id', String(sent.id));
      fd.set('spent', 'no');
      fd.set('note', 'Bought it anyway');
      await act('receiver', 'mark a rejected request done', `#${sent.id}`, () => markRequestDone(fd), 'refuse');
    }
  }

  // Orders already dealt with: a delivery against a rejected order, and a second delivery against a delivered one.
  if (d >= 1) {
    const [rejected] = await serviceSelect<{ id: number; supplier_id: string }>(
      `orders?select=id,supplier_id&outlet_id=eq.${outlet}&status=eq.rejected&order=id.desc&limit=1`,
    );
    const sup = rejected ? (SUP_KEYS.find((k) => S[k] === rejected.supplier_id) ?? 'veg') : null;
    if (rejected && sup) {
      const r = await receive({
        by: 'receiver',
        sup,
        lines: [lineFor(sup)],
        orderId: rejected.id,
        scenario: 'delivery against a rejected order',
      });
      expectThat(
        'A delivery against a rejected order does not post as an ordered delivery',
        r.r?.kind !== 'posted',
        `${r.r?.kind ?? 'error'}${r.r?.message ? `: ${r.r.message}` : ''}`,
        'medium',
      );
    }
    const delivered = BILLS.find((b) => b.order && b.outcome.startsWith('posted') && b.date === today);
    if (delivered) {
      const [o] = await serviceSelect<{ order_id: number; supplier_id: string }>(
        `documents?select=order_id,supplier_id&outlet_id=eq.${outlet}&order_id=not.is.null&business_date=eq.${today}&limit=1`,
      ).catch(() => [] as any[]);
      const s2 = o ? SUP_KEYS.find((k) => S[k] === o.supplier_id) : null;
      if (o && s2)
        await receive({
          by: 'receiver2',
          sup: s2,
          lines: [lineFor(s2)],
          orderId: o.order_id,
          scenario: 'second delivery against the same order',
        });
    }
  }

  // People: a weekend receiver gets a PIN, gets it wrong five times, is reset, and later loses access.
  if (d === 3) {
    clock(today, '15:45');
    const [sunil] = await serviceSelect<{ id: string; phone: string }>(
      `people?select=id,phone&phone=eq.${encodeURIComponent(COVER.phone)}`,
    );
    if (sunil) {
      const sunilPin = makePin();
      await act('owner', 'set a PIN for the new receiver', 'Sunil', () => setPinFor(sunil.id, sunilPin));
      const tries: string[] = [];
      for (let i = 0; i < 5; i++) {
        const wrongPin = makePin();
        if (wrongPin === sunilPin) continue;
        const r = await signInWithPin(sunil.phone, wrongPin, 'IN', 'staff');
        tries.push(r.ok ? 'IN' : 'wrong');
      }
      const locked = await signInWithPin(sunil.phone, sunilPin, 'IN', 'staff');
      expectThat(
        'Five wrong PINs lock the account, even against the right PIN after',
        !locked.ok && /Too many wrong PINs/.test(locked.message),
        `${tries.join(', ')} → right PIN: ${locked.ok ? 'signed in' : locked.message}`,
      );
      const newPin = makePin();
      await act('owner', 'reset the locked PIN', 'Sunil', () => setPinFor(sunil.id, newPin));
      const back = await signInWithPin(sunil.phone, newPin, 'IN', 'staff');
      expectThat(
        'After the owner resets it, the new PIN signs in (and must be changed)',
        back.ok && back.mustChangePin,
        back.ok ? `in, must change PIN: ${back.mustChangePin}` : back.message,
      );
      const sunilAs = { id: sunil.id, name: COVER.name, phone: sunil.phone, pin: newPin, role: 'receiver' } as Person;
      const oldCookie = await sessionCookie(sunil.id);
      await act('owner', 'end access', 'Sunil: weekend cover finished', () =>
        endAccess(sunil.id, 'Weekend cover finished'),
      );
      const gone = await signInWithPin(sunil.phone, newPin, 'IN', 'staff');
      expectThat('A person whose access ended cannot sign in', !gone.ok, gone.ok ? 'signed in' : gone.message);
      // Their phone still holds the old session: a bill sent from it is refused.
      const spec = { by: sunilAs, supplierId: S.veg, invoice: `EDGE-GONE-${invoiceSeq++}`, lines: [lineFor('veg')] };
      let after = 'not attempted';
      try {
        cookieJar().clear();
        cookieJar().set('kanjo_session', oldCookie);
        const s = await startBill(spec).catch((e) => {
          throw e;
        });
        const r: any = await submitBill(detailsFor(spec, s.documentId));
        after = r?.kind ?? JSON.stringify(r).slice(0, 80);
      } catch (e) {
        after = `refused: ${String((e as Error).message).slice(0, 100)}`;
      }
      expectThat(
        "A bill from an ended person's old session is refused",
        !/^posted|^exception|^checked/.test(after),
        after,
      );
    }
  }
}

/* ------------------------------------------------------------------ the floor (SIM_FLOOR=1) */

// With SIM_FLOOR=1 the week also runs a second business: a restaurant that runs its own tables (Kanjō M2). Every
// evening is a dinner service of 60 to 120 covers, seated in up to three waves: guests order from the QR code on their
// own phones (through the table's route handlers, as the guest page does) or the waiter takes the order; the waiter
// accepts with the number of guests and declines a prank from an empty table; the kitchen, the tandoor and the bar work
// their tickets; the waiter serves, cancels a dish before it's started and asks for a void after (the GM approves), and
// asks for discounts (the GM decides, or the owner over the business's ₹1,000 limit); guests ask for the bill; the
// waiter takes it in one part or several, cash, card or UPI, with tips. Each night closes from the bills: the report
// built from them, the card slip, the banking, the blind count, the close. On Wednesday a table is still open at the
// count and holds it until it pays; on every night but Sunday a table seated after the count belongs to the next day.
// Tips are shared out from the till as each evening starts. At the end: the tips owed (2400) are the tips taken less
// those paid out, and the outlet's invoice numbers run 1, 2, 3… without a gap in the financial year.
// The floor draws its own random numbers, so the first outlet's week is the same with it or without it.

const FLOOR = process.env.SIM_FLOOR === '1';
const previousLive = process.env.KANJO_LIVE;

let fseed = (Number(process.env.SIM_SEED ?? 20261123) ^ 0x2f1007) | 0;
const frand = () => {
  fseed |= 0;
  fseed = (fseed + 0x6d2b79f5) | 0;
  let t = Math.imul(fseed ^ (fseed >>> 15), 1 | fseed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const fint = (a: number, b: number) => a + Math.floor(frand() * (b - a + 1));
const fpick = <T>(xs: readonly T[]) => xs[Math.floor(frand() * xs.length)]!;

const FLOOR_BUSINESS = 'Saffron Courtyard Restaurants (week sim)';
const FLOOR_OUTLET = 'Saffron Courtyard, Bandra (week sim)';
type FloorRole = 'fowner' | 'faccountant' | 'fgm' | 'waiter' | 'waiter2' | 'cook';
const FLOOR_TEAM: { key: FloorRole; name: string; role: string; duties: string; is: RoleKey | FloorRoleKey }[] = [
  { key: 'fowner', name: 'Arjun (owner, Saffron Courtyard)', role: 'owner', duties: '{}', is: 'owner' },
  {
    key: 'faccountant',
    name: 'Lata (accountant, Saffron Courtyard)',
    role: 'accountant',
    duties: '{}',
    is: 'accountant',
  },
  { key: 'fgm', name: 'Neha (GM, Saffron Courtyard)', role: 'gm', duties: '{}', is: 'gm' },
  { key: 'waiter', name: 'Anil (waiter)', role: 'staff', duties: '{service}', is: 'waiter' },
  { key: 'waiter2', name: 'Farida (waiter)', role: 'staff', duties: '{service}', is: 'waiter' },
  { key: 'cook', name: 'Rekha (cook)', role: 'staff', duties: '{kitchen}', is: 'cook' },
];
const F = {} as Record<FloorRole, Person>;
let floorOutlet = '';
let invoiceCode = '';

type Kind = 'starter' | 'main' | 'bread' | 'drink' | 'dessert';
type StationName = 'Kitchen' | 'Bar' | 'Tandoor';
// Prices in rupees, preparation in minutes (0: nothing to prepare, so no station and ready the moment it's accepted).
const FLOOR_MENU: {
  category: string;
  kind: Kind;
  name: string;
  price: number;
  prep: number;
  station: StationName | null;
  diet: 'veg' | 'non_veg';
}[] = [
  {
    category: 'Starters',
    kind: 'starter',
    name: 'Paneer tikka',
    price: 290,
    prep: 12,
    station: 'Tandoor',
    diet: 'veg',
  },
  {
    category: 'Starters',
    kind: 'starter',
    name: 'Chicken 65',
    price: 340,
    prep: 12,
    station: 'Kitchen',
    diet: 'non_veg',
  },
  {
    category: 'Starters',
    kind: 'starter',
    name: 'Hara bhara kebab',
    price: 240,
    prep: 10,
    station: 'Kitchen',
    diet: 'veg',
  },
  {
    category: 'Mains',
    kind: 'main',
    name: 'Butter chicken',
    price: 420,
    prep: 18,
    station: 'Kitchen',
    diet: 'non_veg',
  },
  {
    category: 'Mains',
    kind: 'main',
    name: 'Paneer butter masala',
    price: 360,
    prep: 15,
    station: 'Kitchen',
    diet: 'veg',
  },
  { category: 'Mains', kind: 'main', name: 'Dal makhani', price: 300, prep: 12, station: 'Kitchen', diet: 'veg' },
  {
    category: 'Mains',
    kind: 'main',
    name: 'Chicken biryani',
    price: 450,
    prep: 20,
    station: 'Kitchen',
    diet: 'non_veg',
  },
  { category: 'Mains', kind: 'main', name: 'Veg biryani', price: 350, prep: 18, station: 'Kitchen', diet: 'veg' },
  { category: 'Breads', kind: 'bread', name: 'Butter naan', price: 70, prep: 6, station: 'Tandoor', diet: 'veg' },
  { category: 'Breads', kind: 'bread', name: 'Garlic naan', price: 90, prep: 6, station: 'Tandoor', diet: 'veg' },
  { category: 'Breads', kind: 'bread', name: 'Tandoori roti', price: 40, prep: 5, station: 'Tandoor', diet: 'veg' },
  { category: 'Drinks', kind: 'drink', name: 'Masala chai', price: 60, prep: 5, station: 'Bar', diet: 'veg' },
  { category: 'Drinks', kind: 'drink', name: 'Sweet lassi', price: 140, prep: 4, station: 'Bar', diet: 'veg' },
  { category: 'Drinks', kind: 'drink', name: 'Fresh lime soda', price: 120, prep: 0, station: null, diet: 'veg' },
  { category: 'Drinks', kind: 'drink', name: 'Mineral water', price: 50, prep: 0, station: null, diet: 'veg' },
  { category: 'Desserts', kind: 'dessert', name: 'Gulab jamun', price: 150, prep: 0, station: null, diet: 'veg' },
  { category: 'Desserts', kind: 'dessert', name: 'Kulfi', price: 160, prep: 0, station: null, diet: 'veg' },
];
const NOTES = ['Less spicy', 'No onion, no garlic', 'Extra butter', 'Make it mild for the child'];
const DISH_ID: Record<string, string> = {};
const DISH_NAME: Record<string, string> = {};
const soldOut = new Set<string>();
interface FloorTableRow {
  id: string;
  label: string;
  token: string;
}
let FT: FloorTableRow[] = [];
const TABLES = 16;
/** Parties per wave: tables 1–14; table 15 stays free for the prank and table 16 for the table seated after the count. */
const WAVE_TABLES = 14;
const WAVE_AT = ['18:30', '19:40', '20:50'];
/** The night a table is still open at the count. */
const OPEN_NIGHT = 2;
/** Rupees over (+) or short (−) at each night's floor count: −₹700 is over the ₹500 tolerance, so the GM explains it. */
const FLOOR_COUNT_PLAN = [0, 0, -200, 0, -700, 100, 0];

interface Party {
  size: number;
  table: FloorTableRow;
  guest: boolean;
  phones: Phone[];
  waiter: 'waiter' | 'waiter2';
  visit: string | null;
}
interface FloorNight {
  date: string;
  plannedCovers: number;
  parties: number;
  guestOrders: number;
  staffOrders: number;
  declined: number;
  cancelled: number;
  voids: number;
  discounts: number;
  ownerDiscounts: number;
  bills: number;
  splits: number;
  tips: number;
  payout: number;
  reopened: number;
  openAtCount: boolean;
  lateTable: string | null;
  closed: boolean;
  badInvoices: string[];
  wrongChange: string[];
}
const NIGHTS: FloorNight[] = [];
/** Every bill paid, by visit: its business day and what was taken (amount and tip, by method). A reopened bill's last payment. */
const PAID = new Map<
  string,
  { date: string; covers: number; tips: number; card: number; cash: number; transfer: number; invoice: string | null }
>();
const PAYOUTS: { date: string; amount: number; key: string }[] = [];
const FLOOR_CLOSES: Record<
  string,
  Partial<TablesDay> & { expected?: number; counted?: number; closed?: boolean; journalOk?: boolean }
> = {};
let night: FloorNight | null = null;
let heldOpen: Party | null = null;
/** The table seated after a count: its business day and covers, which that day's bills count on top of its own plan. */
let carried: { date: string; covers: number } | null = null;

const hmPlus = (base: string, minutes: number) => {
  const [h, m] = base.split(':').map(Number) as [number, number];
  const t = h * 60 + m + minutes;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
const tableName = (label: string) => `Table ${label}`;
/** The financial year an invoice number carries, as `yy-yy` (April to March). */
const fyOf = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const start = m < 4 ? y - 1 : y;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
};
const dishes = (lines: { dish_id: string; qty: number }[]) =>
  lines.map((l) => `${l.qty} × ${DISH_NAME[l.dish_id] ?? '?'}`).join(', ');
const floorProblem = (title: string, detail: string) => finding('high', `Floor: ${title}`, detail);

/** The floor business, its outlet (which runs tables: the database gives it Kitchen and Bar), its team and opening balances. */
function buildFloorOutlet() {
  floorOutlet = randomUUID();
  const business = randomUUID();
  const used = new Set<string>([COVER.phone, INTRUDER_PHONE, ...Object.values(P).map((p) => p.phone)]);
  const phone = (): string => {
    const n = `+91${fint(6, 9)}${String(fint(0, 999_999_999)).padStart(9, '0')}`;
    if (used.has(n) || n.startsWith('+9198000000')) return phone();
    used.add(n);
    return n;
  };
  for (const t of FLOOR_TEAM) F[t.key] = { id: randomUUID(), name: t.name, phone: phone(), pin: makePin(), role: t.is };
  psql(`
    insert into public.businesses (id, name, legal_name, address, state, gst_rate_bp, service_charge_bp, discount_limit_kobo)
      values (${q(business)}, ${q(FLOOR_BUSINESS)}, 'Saffron Courtyard Hospitality Private Limited', 'Hill Road, Bandra West, Mumbai 400050', 'Maharashtra', 500, 1000, 100000);
    insert into public.outlets (id, name, business_id, city, sales_source) values (${q(floorOutlet)}, ${q(FLOOR_OUTLET)}, ${q(business)}, 'Mumbai', 'tables');
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      ${FLOOR_TEAM.map((t) => `(${q(F[t.key].id)}, ${q(t.name)}, ${q(F[t.key].phone)}, extensions.crypt(${q(F[t.key].pin)}, extensions.gen_salt('bf', 4)), now())`).join(',\n      ')};
    insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
      ${FLOOR_TEAM.map((t) => `(${q(F[t.key].id)}, ${q(floorOutlet)}, ${q(t.role)}, ${q(t.duties)}, date '2026-11-01')`).join(',\n      ')};
    set kanjo.test_clock = '2026-11-22 20:00+05:30';
    select public.post_entry(${q(floorOutlet)}, public.business_date_for(public.kanjo_now()), 'opening', 'Opening balances', ${q(`opening:${floorOutlet}`)},
      '[{"account":"1000","debit":5000000},{"account":"1020","debit":100000000},{"account":"3900","credit":105000000}]', 'posting-1.0', ${q(F.faccountant.id)});
    reset kanjo.test_clock;
  `);
}

/* ---------------- the log, for the floor's people and the guests' phones */

async function logged<T>(
  role: Ev['role'],
  who: string,
  action: string,
  detail: string,
  run: () => Promise<T>,
  expected: Ev['expected'],
  read: (r: T) => { outcome: string; ok: boolean },
): Promise<T | undefined> {
  progress(`  > ${today} ${nowHm} ${who} starts ${action}`);
  const t0 = performance.now();
  let r: T | undefined, err: unknown;
  try {
    r = await run();
    await settle();
  } catch (e) {
    err = e;
  }
  const ms = Math.round(performance.now() - t0);
  const s = err ? { outcome: `ERROR: ${(err as Error).message?.slice(0, 200)}`, ok: false } : read(r as T);
  const ev: Ev = {
    seq: LOG.length + 1,
    day: DAYNAME[dayIx]!,
    date: today,
    time: nowHm,
    role,
    who,
    action,
    detail,
    outcome: s.outcome,
    ok: s.ok,
    expected,
    ms,
  };
  if (err) {
    ev.flag = 'crash';
    floorProblem(`${action} threw an error`, `${who} at ${today} ${nowHm}: ${s.outcome}`);
  } else if (expected === 'refuse' && s.ok) {
    ev.flag = 'permission';
    floorProblem(`${who} was allowed to ${action}`, `Expected a refusal; got: ${s.outcome}`);
  } else if (expected === 'ok' && !s.ok) {
    ev.flag = 'refused';
    floorProblem(`${action} was refused`, `${who} at ${today} ${nowHm} (${detail}): ${s.outcome}`);
  }
  if (ms > 3000) finding('low', `${action} was slow`, `${ms} ms at ${today} ${nowHm}`);
  LOG.push(ev);
  progress(`${ev.date} ${ev.time} ${ev.who} | ${ev.action} | ${ev.outcome} | ${ev.ms}ms`);
  return r;
}
/** One of the floor's people acts (their session cookie only). */
async function fact<T>(
  who: FloorRole,
  action: string,
  detail: string,
  run: () => Promise<T>,
  expected: Ev['expected'] = 'ok',
) {
  await as(F[who]);
  return logged(who, F[who].name, action, detail, run, expected, summarize);
}
const heard = (a: Answer) => ({
  outcome:
    a.status === 200
      ? `HTTP 200${typeof a.body?.order_id === 'number' ? `, order #${a.body.order_id}` : ''}`
      : `HTTP ${a.status}: ${a.body?.error ?? ''}`,
  ok: a.status === 200,
});
/** A guest's phone calls the table's route handlers. */
const gact = (p: Phone, action: string, detail: string, run: () => Promise<Answer>, expected: Ev['expected'] = 'ok') =>
  logged('guest', `Guest (${p.label})`, action, detail, run, expected, heard);

/* ---------------- the staff screens' own reads (their feed routes) */

async function floorFeed<T>(who: FloorRole, url: string, route: (r: Request) => Promise<Response>): Promise<T> {
  await as(F[who]);
  const res = await route(new Request(`http://localhost:3000${url}`));
  if (res.status !== 200) throw new Error(`${url} answered ${res.status} for ${F[who].name}`);
  return (await res.json()) as T;
}
const boardAs = (who: FloorRole) => floorFeed<Board>(who, '/floor/feed', floorFeedRoute);
const visitAs = (who: FloorRole, visit: string) =>
  floorFeed<VisitDetail>(who, `/floor/feed?visit=${visit}`, floorFeedRoute);
const stationNow = () => floorFeed<StationBoard>('cook', '/station/feed', stationFeedRoute);

/* ---------------- setting up: the owner's menu, stations, tables and guest page, through the owner's own actions */

async function setUpFloor() {
  clock(WEEK[0]!, '07:00');
  const form = (entries: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(entries)) f.set(k, v);
    return f;
  };
  await fact('fowner', 'set up the guest page', 'guest ordering on, invoice code SC', () =>
    saveGuestPageAction(form({ guestOrdering: 'yes', brandColour: '#8a3b12', invoiceCode: 'SC' })),
  );
  await fact('fowner', 'add a station', 'Tandoor', () =>
    saveStationAction({ id: null, name: 'Tandoor', kind: 'kitchen', active: true }),
  );
  await as(F.fowner);
  const stations = Object.fromEntries((await stationsAt(F.fowner.id, floorOutlet)).map((s) => [s.name, s.id]));
  for (const c of [...new Set(FLOOR_MENU.map((m) => m.category))])
    await fact('fowner', 'add a menu category', c, () => saveCategoryAction({ id: null, name: c, active: true }));
  await as(F.fowner);
  const categories = Object.fromEntries((await categoriesAt(F.fowner.id, floorOutlet)).map((c) => [c.name, c.id]));
  for (const m of FLOOR_MENU) {
    await fact(
      'fowner',
      'add a dish',
      `${m.name}, ₹${m.price}, ${m.prep} min${m.station ? `, ${m.station}` : ''}`,
      () =>
        saveDishAction(
          form({
            id: '',
            categoryId: categories[m.category]!,
            name: m.name,
            description: '',
            price: String(m.price),
            prepMinutes: String(m.prep),
            stationId: m.station ? stations[m.station]! : '',
            diet: m.diet,
            active: 'yes',
          }),
        ),
    );
  }
  await as(F.fowner);
  for (const d of await dishesAt(F.fowner.id, floorOutlet)) {
    DISH_ID[d.name] = d.id;
    DISH_NAME[d.id] = d.name;
  }
  for (let n = 1; n <= TABLES; n++) {
    const seats = n <= 4 ? '2' : n <= 12 ? '4' : '6';
    await fact('fowner', 'add a table', `Table ${n}, ${seats} seats`, () =>
      saveTableAction({ id: null, label: String(n), seats, active: true }),
    );
  }
  // The tables' QR codes, as printed (read with the service key, as the printed codes hold them).
  const rows = await serviceSelect<FloorTableRow>(`dining_tables?select=id,label,token&outlet_id=eq.${floorOutlet}`);
  FT = rows.sort((a, b) => Number(a.label) - Number(b.label));
  const [settings] = await serviceSelect<{ invoice_code: string }>(
    `floor_settings?select=invoice_code&outlet_id=eq.${floorOutlet}`,
  );
  invoiceCode = settings?.invoice_code ?? '';
  expectThat(
    'Floor: the owner set up the menu, the stations and the tables',
    FLOOR_MENU.every((m) => DISH_ID[m.name]) && FT.length === TABLES && invoiceCode === 'SC',
    `${Object.keys(DISH_ID).length} dishes, ${FT.length} tables, invoice code ${invoiceCode}`,
  );
}

/* ---------------- a night's service */

const SIZES = [1, 2, 2, 2, 2, 3, 3, 4, 4, 4, 5, 6];
/** Party sizes adding up to the night's covers, in at most three waves of tables. */
function seatPlan(target: number): number[] {
  const sizes: number[] = [];
  let covers = 0;
  while (covers < target && sizes.length < WAVE_TABLES * WAVE_AT.length) {
    const s = Math.min(fpick(SIZES), target - covers);
    sizes.push(s);
    covers += s;
  }
  for (let i = 0; covers < target && i < sizes.length; i++) {
    const add = Math.min(6 - sizes[i]!, target - covers);
    sizes[i] = sizes[i]! + add;
    covers += add;
  }
  return sizes;
}

/** What a party orders: round 1 starters, mains, breads and drinks; round 2 desserts and more drinks. */
function linesFor(size: number, round: 1 | 2): OrderLineInput[] {
  const want = new Map<string, number>();
  const add = (kind: Kind, n: number) => {
    const choices = FLOOR_MENU.filter((m) => m.kind === kind && !soldOut.has(m.name));
    for (let i = 0; i < n; i++) {
      const m = fpick(choices);
      want.set(m.name, (want.get(m.name) ?? 0) + 1);
    }
  };
  if (round === 1) {
    add('starter', Math.floor(size / 2));
    add('main', Math.max(1, Math.ceil(size * 0.7)));
    add('bread', size);
    add('drink', fint(1, size));
  } else {
    if (frand() < 0.6) add('dessert', fint(1, size));
    add('drink', fint(1, Math.max(1, Math.ceil(size / 2))));
  }
  return [...want].map(([name, qty]) => ({ dish_id: DISH_ID[name]!, qty, note: frand() < 0.06 ? fpick(NOTES) : null }));
}

/** How a bill is paid: mostly in one go (card, UPI or cash), sometimes split two or three ways; tips now and then. */
function partsFor(total: number): { parts: PaymentPart[]; split: boolean } {
  const tens = (k: number) => Math.round(k / 1000) * 1000;
  const tipFor = (method: PaymentMethod, amount: number) => {
    const r = frand();
    if (method === 'card' && r < 0.35) return Math.max(2000, tens(amount * (0.05 + frand() * 0.05)));
    if (method === 'upi_transfer' && r < 0.12) return fint(2, 10) * 1000;
    if (method === 'cash' && r < 0.4) return fint(1, 10) * 1000;
    return 0;
  };
  // Cash: the exact money, or the next ₹500 note with change to give back.
  const given = (amount: number, tip: number) => (frand() < 0.3 ? null : Math.ceil((amount + tip) / 50_000) * 50_000);
  const part = (method: PaymentMethod, amount: number): PaymentPart => {
    const tip = tipFor(method, amount);
    return { method, amount_kobo: amount, tip_kobo: tip, tendered_kobo: method === 'cash' ? given(amount, tip) : null };
  };
  if (total < 60_000 || frand() < 0.72)
    return {
      parts: [
        part(fpick(['card', 'card', 'upi_transfer', 'upi_transfer', 'upi_transfer', 'cash'] as PaymentMethod[]), total),
      ],
      split: false,
    };
  const methods: PaymentMethod[] =
    frand() < 0.35
      ? ['upi_transfer', 'cash', 'card']
      : fpick([
          ['upi_transfer', 'cash'],
          ['card', 'upi_transfer'],
          ['card', 'cash'],
        ] as PaymentMethod[][]);
  const share = Math.floor(total / methods.length / 1000) * 1000; // ₹10 shares; the last part takes the rest
  return {
    parts: methods.map((m, i) => part(m, i < methods.length - 1 ? share : total - share * (methods.length - 1))),
    split: true,
  };
}
const described = (parts: PaymentPart[]) =>
  parts
    .map(
      (p) =>
        `${p.method === 'upi_transfer' ? 'UPI' : p.method} ${formatRupees(p.amount_kobo)}${p.tip_kobo ? ` + ${formatRupees(p.tip_kobo)} tip` : ''}${p.tendered_kobo ? ` (${formatRupees(p.tendered_kobo)} given)` : ''}`,
    )
    .join(' + ');

/** Records a payment that went through, and checks its invoice number and change. */
function recordPaid(
  d: VisitDetail,
  parts: PaymentPart[],
  r: { invoice_no: string | null; change_kobo: number | null },
  split: boolean,
) {
  const by = (m: PaymentMethod) =>
    parts.filter((p) => p.method === m).reduce((t, p) => t + p.amount_kobo + p.tip_kobo, 0);
  const tips = parts.reduce((t, p) => t + p.tip_kobo, 0);
  PAID.set(d.visit.id, {
    date: d.visit.business_date,
    covers: d.visit.covers ?? 0,
    tips,
    card: by('card'),
    cash: by('cash'),
    transfer: by('upi_transfer'),
    invoice: r.invoice_no,
  });
  if (!night) return;
  night.bills++;
  night.tips += tips;
  if (split) night.splits++;
  if (!r.invoice_no || !new RegExp(`^${invoiceCode}/${fyOf(d.visit.business_date)}/\\d{6}$`).test(r.invoice_no))
    night.badInvoices.push(`${tableName(d.visit.tableLabel)}: ${r.invoice_no}`);
  const change = parts.reduce(
    (t, p) => t + (p.tendered_kobo === null ? 0 : p.tendered_kobo - p.amount_kobo - p.tip_kobo),
    0,
  );
  if ((r.change_kobo ?? 0) !== change)
    night.wrongChange.push(`${tableName(d.visit.tableLabel)}: ${r.change_kobo} for ${change}`);
}

/** The waiters accept what's waiting (with the number of guests at a table with no bill yet) and decline the prank. */
async function acceptWaiting(parties: Party[], prank: number | null) {
  const b = await boardAs('waiter');
  for (const o of b.orders) {
    const p = parties.find((x) => x.table.id === o.tableId);
    if (o.id === prank || !p) {
      const r = await fact(
        'waiter',
        'decline a guest order',
        `${tableName(o.tableLabel)}: nobody is seated there`,
        () => declineGuestOrder(o.id, 'Nobody is seated at this table'),
      );
      if (r?.ok && night) night.declined++;
      continue;
    }
    const r = await fact(
      p.waiter,
      'accept a guest order',
      `${tableName(o.tableLabel)}${o.hasVisit ? '' : `, ${p.size} guests`}`,
      () => acceptGuestOrder(o.id, o.hasVisit ? null : p.size),
    );
    if (r?.ok) p.visit = r.visit_id;
  }
}

/** The cook works every ticket at every station: Start the new ones, or mark the started ones ready. */
async function cookAll(to: 'preparing' | 'ready') {
  const s = await stationNow();
  const name = new Map(s.stations.map((x) => [x.id, x.name]));
  for (const t of s.tickets.filter((x) => x.status === (to === 'preparing' ? 'new' : 'preparing'))) {
    await fact(
      'cook',
      to === 'preparing' ? 'start a ticket' : 'mark a ticket ready',
      `${name.get(t.stationId) ?? '?'}: ${tableName(t.tableLabel)}`,
      () => moveTicket(t.id, to),
    );
  }
}

/** The waiters take out everything ready and mark it served. */
async function serveReady(parties: Party[]) {
  const b = await boardAs('waiter');
  for (const r of b.ready) {
    const who = parties.find((p) => p.visit === r.visitId)?.waiter ?? 'waiter';
    await fact(who, 'mark served', `${tableName(r.tableLabel)}: ${r.ids.length} dish(es)`, () => markServed(r.ids));
  }
}

/** A dish the guests changed their mind about before the kitchen started it: cancelled. */
async function cancelOne(parties: Party[]) {
  for (const p of parties.filter((x) => x.visit)) {
    const d = await visitAs(p.waiter, p.visit!);
    // A dish on a ticket with another dish on it, so the ticket still goes to the station.
    const line = d.lines.find(
      (l) =>
        l.status === 'new' &&
        l.ticket_id &&
        d.lines.some((o) => o.id !== l.id && o.ticket_id === l.ticket_id && o.status === 'new'),
    );
    if (!line) continue;
    const r = await fact(
      p.waiter,
      'cancel a dish before the kitchen starts it',
      `${tableName(d.visit.tableLabel)}: ${line.name}`,
      () => cancelDishes([line.id], 'The guest changed their mind'),
    );
    if (r?.ok && night) night.cancelled++;
    return;
  }
}

/** A dish sent back after the kitchen started it: the waiter asks for the void, the GM approves it. */
async function voidOne(parties: Party[]) {
  for (const p of parties.filter((x) => x.visit)) {
    const d = await visitAs(p.waiter, p.visit!);
    // A dish on a ticket with another dish still cooking, so the ticket carries on.
    const line = d.lines.find(
      (l) =>
        l.status === 'preparing' &&
        d.lines.some((o) => o.id !== l.id && o.ticket_id === l.ticket_id && o.status === 'preparing'),
    );
    if (!line) continue;
    const asked = await fact(p.waiter, 'ask for a void', `${tableName(d.visit.tableLabel)}: ${line.name}`, () =>
      voidDishes([line.id], 'The guest found it too spicy'),
    );
    if (!asked?.ok) return;
    if (asked.approved) {
      floorProblem(
        'A void after the kitchen started went through without the GM',
        `${tableName(d.visit.tableLabel)}: ${line.name}`,
      );
      return;
    }
    const pending = (await boardAs('fgm')).voids.find((v) => v.visitId === p.visit);
    if (!pending) {
      floorProblem("A void asked for is not on the GM's board", `${tableName(d.visit.tableLabel)}: ${line.name}`);
      return;
    }
    const r = await fact('fgm', 'approve a void', `${tableName(d.visit.tableLabel)}: ${line.name}`, () =>
      decideApproval('void', pending.id, true, 'Sent back to the kitchen'),
    );
    if (r?.ok && night) night.voids++;
    return;
  }
}

/** A discount: on one dish or the whole bill, decided by the GM, or by the owner when it's over the business's limit. */
async function discountOne(parties: Party[], overLimit: boolean) {
  const open = parties.filter((x) => x.visit);
  if (!open.length) return;
  const details: VisitDetail[] = [];
  for (const p of open) details.push(await visitAs(p.waiter, p.visit!));
  const d = overLimit
    ? details.reduce((a, b) => ((b.bill?.dishes_kobo ?? 0) > (a.bill?.dishes_kobo ?? 0) ? b : a))
    : fpick(details);
  const p = open.find((x) => x.visit === d.visit.id)!;
  const dishesKobo = d.bill?.dishes_kobo ?? 0;
  let line: number | null = null;
  let amount: number;
  let reason: string;
  if (overLimit) {
    amount = 120_000; // ₹1,200, over the ₹1,000 limit
    reason = 'Regular guests, a birthday dinner';
    if (dishesKobo < amount + 10_000) {
      finding(
        'low',
        "Floor: no bill big enough for the owner's discount tonight",
        `largest ${formatRupees(dishesKobo)}`,
      );
      return;
    }
  } else {
    const served = d.lines.filter((l) => l.status === 'served' && l.price_kobo >= 10_000 && !l.discountWaiting);
    if (served.length > 0 && frand() < 0.6) {
      const l = fpick(served);
      line = l.id;
      amount = Math.min(l.price_kobo, fint(5, 15) * 1000);
      reason = 'The dish came out late';
    } else {
      amount = Math.min(90_000, Math.floor((dishesKobo * 0.1) / 1000) * 1000);
      reason = 'Ten percent off for regulars';
    }
    if (amount <= 0) return;
  }
  const asked = await fact(
    p.waiter,
    'ask for a discount',
    `${tableName(d.visit.tableLabel)}: ${formatRupees(amount)} off ${line ? 'a dish' : 'the bill'}`,
    () => askDiscount(d.visit.id, line, amount, reason),
  );
  if (!asked?.ok) return;
  const pending = (await boardAs('fgm')).discounts.find((x) => x.visitId === d.visit.id);
  if (!pending) {
    floorProblem(
      "A discount asked for is not on the GM's board",
      `${tableName(d.visit.tableLabel)}: ${formatRupees(amount)}`,
    );
    return;
  }
  if (pending.needsOwner !== overLimit)
    floorProblem(
      'A discount went to the wrong person to decide',
      `${formatRupees(amount)}: needs the owner ${pending.needsOwner}`,
    );
  if (pending.needsOwner) {
    await fact(
      'fgm',
      'approve a discount over the limit',
      formatRupees(amount),
      () => decideApproval('discount', pending.id, true, ''),
      'refuse',
    );
    const r = await fact(
      'fowner',
      'approve a discount over the limit',
      `${tableName(d.visit.tableLabel)}: ${formatRupees(amount)}`,
      () => decideApproval('discount', pending.id, true, 'For our regulars'),
    );
    if (r?.ok && night) {
      night.discounts++;
      night.ownerDiscounts++;
    }
  } else {
    const r = await fact('fgm', 'approve a discount', `${tableName(d.visit.tableLabel)}: ${formatRupees(amount)}`, () =>
      decideApproval('discount', pending.id, true, ''),
    );
    if (r?.ok && night) night.discounts++;
  }
}

/** Payment for these parties: the waiter reads each bill, then takes up to four at the same moment. */
async function payParties(parties: Party[]) {
  for (const w of ['waiter', 'waiter2'] as const) {
    const mine = parties.filter((p) => p.waiter === w && p.visit);
    for (let i = 0; i < mine.length; i += 4) {
      const shown: VisitDetail[] = [];
      for (const p of mine.slice(i, i + 4)) {
        const d = await visitAs(w, p.visit!);
        if (!d.bill || d.bill.total_kobo <= 0) {
          floorProblem('A bill to pay has no total', `${tableName(d.visit.tableLabel)}: ${JSON.stringify(d.bill)}`);
          continue;
        }
        shown.push(d);
      }
      const plans = shown.map((d) => ({ d, ...partsFor(d.bill!.total_kobo) }));
      await as(F[w]);
      await Promise.all(
        plans.map(async ({ d, parts, split }) => {
          const r = await logged(
            w,
            F[w].name,
            'take payment',
            `${tableName(d.visit.tableLabel)}: ${formatRupees(d.bill!.total_kobo)} by ${described(parts)}`,
            () => payBill(d.visit.id, d.visit.rev, parts, randomUUID()),
            'ok',
            summarize,
          );
          if (r?.ok) recordPaid(d, parts, r, split);
        }),
      );
    }
  }
}

/** Tips owed from the nights before, shared out of the till as the shift starts; once, the form is sent twice. */
async function tipsPayout(d: number, date: string) {
  clock(date, '18:20');
  await as(F.fgm);
  const owed = await tipsOwed(F.fgm.id, floorOutlet);
  if (owed < 10_000) return;
  const amount = Math.floor((owed * 0.9) / 1000) * 1000;
  const key = randomUUID();
  const r = await fact('fgm', 'pay out tips', `${formatRupees(amount)} of ${formatRupees(owed)} owed`, () =>
    payOutTips(typed(amount), 'Shared among the floor team', key),
  );
  if (!r?.ok) return;
  PAYOUTS.push({ date, amount, key });
  if (night) night.payout = amount;
  if (d === 2) {
    await fact('fgm', 'pay out tips again (the same form sent twice)', formatRupees(amount), () =>
      payOutTips(typed(amount), 'Shared among the floor team', key),
    );
    await fact(
      'fgm',
      'pay out tips again with another amount',
      formatRupees(amount + 1000),
      () => payOutTips(typed(amount + 1000), 'Shared among the floor team', key),
      'refuse',
    );
    const entries = await serviceSelect<{ id: number }>(
      `journal_entries?select=id&idempotency_key=eq.${encodeURIComponent(`tips:${floorOutlet}:${key}`)}`,
    );
    await as(F.fgm);
    const after = await tipsOwed(F.fgm.id, floorOutlet);
    expectThat(
      'Floor: tips are paid out once, however often the form is sent',
      entries.length === 1 && after === owed - amount,
      `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}; owed ${formatRupees(owed)} → ${formatRupees(after)} after paying out ${formatRupees(amount)}`,
    );
  }
}

async function serveWave(d: number, date: string, parties: Party[], start: string, wave: number, lastWave: boolean) {
  const at = (minutes: number) => clock(date, hmPlus(start, minutes));
  // Seated: guests order from the QR code, or the waiter takes the order (which opens the bill straight away).
  at(0);
  for (const p of parties) {
    const lines = linesFor(p.size, 1);
    if (p.guest) {
      const a = await gact(p.phones[0]!, 'order from the table', `${tableName(p.table.label)}: ${dishes(lines)}`, () =>
        guestOrder(p.phones[0]!, p.table.token, lines),
      );
      if (a?.status === 200 && night) night.guestOrders++;
    } else {
      const r = await fact(
        p.waiter,
        'take an order',
        `${tableName(p.table.label)}, ${p.size} guests: ${dishes(lines)}`,
        () => sendStaffOrder({ table: p.table.id, lines, covers: p.size, note: '', key: randomUUID() }),
      );
      if (r?.ok) {
        p.visit = r.visit_id;
        if (night) night.staffOrders++;
      }
    }
  }
  // Once a night, a prank from table 15, where nobody sits; and while a dish is sold out, it can't be ordered.
  let prank: number | null = null;
  if (wave === 0) {
    const empty = FT[WAVE_TABLES]!;
    const ph = guestPhone(`${date} prank`);
    const a = await gact(ph, 'order from an empty table', `${tableName(empty.label)}: 10 × Mineral water`, () =>
      guestOrder(ph, empty.token, [{ dish_id: DISH_ID['Mineral water']!, qty: 10 }]),
    );
    if (a?.status === 200) prank = a.body.order_id as number;
    const out = [...soldOut][0];
    const p = parties.find((x) => x.guest);
    if (out && p) {
      const late = guestPhone(`${date} T${p.table.label} late arrival`);
      await gact(
        late,
        'order a sold-out dish',
        `${tableName(p.table.label)}: ${out}`,
        () => guestOrder(late, p.table.token, [{ dish_id: DISH_ID[out]!, qty: 1 }]),
        'refuse',
      );
    }
  }
  at(3);
  await acceptWaiting(parties, prank);
  // A second phone at some tables orders drinks: it waits for the waiter, and joins the bill once accepted.
  at(6);
  for (const p of parties.filter((x) => x.guest && x.visit && x.size > 1 && frand() < 0.35)) {
    const ph = guestPhone(`${date} T${p.table.label} #2`);
    p.phones.push(ph);
    const lines = [
      { dish_id: DISH_ID[fpick(['Masala chai', 'Sweet lassi', 'Fresh lime soda'])]!, qty: fint(1, 2), note: null },
    ];
    const a = await gact(
      ph,
      'order from the table (a second phone)',
      `${tableName(p.table.label)}: ${dishes(lines)}`,
      () => guestOrder(ph, p.table.token, lines),
    );
    if (a?.status === 200 && night) night.guestOrders++;
  }
  at(8);
  await acceptWaiting(parties, null);
  at(9);
  if (wave === 0) await cancelOne(parties);
  at(10);
  await cookAll('preparing');
  at(14);
  if (wave < 2 && frand() < 0.7) await voidOne(parties);
  at(26);
  await cookAll('ready');
  at(28);
  await serveReady(parties);

  // Round two at about half the tables: desserts (nothing to prepare) and more drinks.
  at(40);
  for (const p of parties.filter((x) => x.visit && frand() < 0.5)) {
    const lines = linesFor(p.size, 2);
    if (p.guest) {
      const a = await gact(
        p.phones[0]!,
        'order more from the table',
        `${tableName(p.table.label)}: ${dishes(lines)}`,
        () => guestOrder(p.phones[0]!, p.table.token, lines),
      );
      if (a?.status === 200 && night) night.guestOrders++;
    } else {
      const r = await fact(p.waiter, 'take more for the table', `${tableName(p.table.label)}: ${dishes(lines)}`, () =>
        sendStaffOrder({ table: p.table.id, lines, covers: null, note: '', key: randomUUID() }),
      );
      if (r?.ok && night) night.staffOrders++;
    }
  }
  at(42);
  await acceptWaiting(parties, null);
  at(44);
  await cookAll('preparing');
  at(50);
  await cookAll('ready');
  at(52);
  await serveReady(parties);

  at(56);
  if (frand() < 0.6) await discountOne(parties, false);
  if (d === 4 && wave === 0) await discountOne(parties, true);
  // Guests ask for the bill from their phones; the waiter brings it.
  at(60);
  for (const p of parties.filter((x) => x.guest && x.visit))
    await gact(p.phones[0]!, 'ask for the bill', tableName(p.table.label), () =>
      askForBill(p.phones[0]!, p.table.token),
    );
  at(64);
  // On Wednesday the last table of the night is still at it when the GM counts.
  const paying = parties.filter((x) => x.visit);
  if (d === OPEN_NIGHT && lastWave && paying.length) heldOpen = paying.pop()!;
  await payParties(paying);

  // Tuesday's second wave: a guest disputes a paid bill; the GM reopens it (with a reason) and it is paid again, keeping its number.
  if (d === 1 && wave === 1 && paying.length) {
    at(68);
    const p = paying[0]!;
    const before = PAID.get(p.visit!);
    const r = await fact('fgm', 'reopen a paid bill', tableName(p.table.label), () =>
      reopenPaidBill(p.visit!, 'The guest disputed the service charge'),
    );
    if (r?.ok) {
      if (night) {
        night.reopened++;
        night.bills--;
        night.tips -= before?.tips ?? 0;
      } // counted again when it is paid again
      await payParties([p]);
      expectThat(
        'Floor: a reopened bill paid again keeps its invoice number',
        !!before?.invoice && PAID.get(p.visit!)?.invoice === before.invoice,
        `${before?.invoice} → ${PAID.get(p.visit!)?.invoice}`,
      );
    }
  }
}

async function floorNight(d: number, date: string) {
  night = {
    date,
    plannedCovers: 0,
    parties: 0,
    guestOrders: 0,
    staffOrders: 0,
    declined: 0,
    cancelled: 0,
    voids: 0,
    discounts: 0,
    ownerDiscounts: 0,
    bills: 0,
    splits: 0,
    tips: 0,
    payout: 0,
    reopened: 0,
    openAtCount: false,
    lateTable: null,
    closed: false,
    badInvoices: [],
    wrongChange: [],
  };
  NIGHTS.push(night);
  heldOpen = null;
  if (d > 0) await tipsPayout(d, date);
  // Thursday: the tandoor runs out of garlic naan; the cook marks it sold out, and it's back on after the close.
  if (d === 3) {
    clock(date, '18:25');
    const r = await fact('cook', 'mark a dish sold out', 'Garlic naan', () => markDish(DISH_ID['Garlic naan']!, false));
    if (r?.ok) soldOut.add('Garlic naan');
  }
  const sizes = seatPlan(fint(60, 120));
  night.plannedCovers = sizes.reduce((t, s) => t + s, 0);
  night.parties = sizes.length;
  const waves: Party[][] = [];
  sizes.forEach((size, i) => {
    const w = Math.floor(i / WAVE_TABLES),
      slot = i % WAVE_TABLES;
    const table = FT[slot]!;
    const guest = frand() < 0.6;
    (waves[w] ??= []).push({
      size,
      table,
      guest,
      phones: guest ? [guestPhone(`${date} T${table.label} wave ${w + 1}`)] : [],
      waiter: slot < 7 ? 'waiter' : 'waiter2',
      visit: null,
    });
  });
  for (const [i, wave] of waves.entries()) await serveWave(d, date, wave, WAVE_AT[i]!, i, i === waves.length - 1);
}

/** The night's close, from the bills. */
async function floorClose(d: number, date: string) {
  clock(date, '22:15');
  const gates = async () => (await closeState(F.fgm.id, floorOutlet, date, true)).gates;
  await fact('fgm', 'build the sales report from the bills', date, () => buildSalesReport(date));
  if (heldOpen) {
    const p = heldOpen;
    const refused = await fact(
      'fgm',
      'count the cash with a table still open',
      date,
      () => saveCount(date, '1000'),
      'refuse',
    );
    const gate = (await gates()).find((g) => g.key === 'tables');
    expectThat(
      'Floor: a table still open blocks the count until it pays',
      (refused as { message?: string } | undefined)?.message === 'A table is still open.' &&
        gate?.ok === false &&
        gate.detail === '1 still open',
      `count: ${summarize(refused).outcome}; gate: ${JSON.stringify(gate)}`,
    );
    clock(date, '22:20');
    await payParties([p]);
    const stale = await fact(
      'fgm',
      'count the cash before building the report again',
      date,
      () => saveCount(date, '1000'),
      'refuse',
    );
    expectThat(
      'Floor: once the last table pays, the count waits for the report to be built again',
      (stale as { message?: string } | undefined)?.message === 'The report is older than the bills: build it again.',
      summarize(stale).outcome,
    );
    await fact('fgm', 'build the sales report again', date, () => buildSalesReport(date));
    if (night) night.openAtCount = true;
    heldOpen = null;
  }

  // The report is the bills: what the waiters took, bill by bill.
  const summary = await serviceRpc<TablesDay>('tables_day_summary', { p_outlet: floorOutlet, p_date: date });
  const carriedIn = carried?.date === date ? carried.covers : 0;
  const mine = [...PAID.values()].filter((x) => x.date === date);
  const sum = (k: 'tips' | 'card' | 'cash' | 'transfer' | 'covers') => mine.reduce((t, x) => t + x[k], 0);
  expectThat(
    `Floor: ${date}'s report from the bills matches what was taken`,
    summary.open_tables === 0 &&
      summary.bills === mine.length &&
      summary.covers === sum('covers') &&
      summary.tips === sum('tips') &&
      summary.card === sum('card') &&
      summary.cash === sum('cash') &&
      summary.transfer === sum('transfer') &&
      summary.card + summary.cash + summary.transfer === summary.gross - summary.discounts + summary.tips,
    `bills ${summary.bills} (taken ${mine.length}), covers ${summary.covers} (${sum('covers')}), tips ${formatRupees(summary.tips)} (${formatRupees(sum('tips'))}), ` +
      `card ${formatRupees(summary.card)} (${formatRupees(sum('card'))}), cash ${formatRupees(summary.cash)} (${formatRupees(sum('cash'))}), ` +
      `UPI ${formatRupees(summary.transfer)} (${formatRupees(sum('transfer'))}), gross ${formatRupees(summary.gross)}, discounts ${formatRupees(summary.discounts)}, open ${summary.open_tables}`,
  );
  const [dc] = await serviceSelect<{ report_id: number | null }>(
    `day_closes?select=report_id&outlet_id=eq.${floorOutlet}&business_date=eq.${date}`,
  );
  type ReportRow = {
    gross_kobo: number;
    discounts_kobo: number;
    taxes_kobo: number;
    service_charge_kobo: number;
    tips_kobo: number;
    card_kobo: number;
    cash_kobo: number;
    transfer_kobo: number;
    covers: number;
    bills: number;
  };
  const [report] = dc?.report_id
    ? await serviceSelect<ReportRow>(
        `pos_reports?select=gross_kobo,discounts_kobo,taxes_kobo,service_charge_kobo,tips_kobo,card_kobo,cash_kobo,transfer_kobo,covers,bills&id=eq.${dc.report_id}`,
      )
    : [];
  expectThat(
    `Floor: ${date}'s sales report says what the bills say`,
    !!report &&
      report.gross_kobo === summary.gross &&
      report.discounts_kobo === summary.discounts &&
      report.taxes_kobo === summary.taxes &&
      report.service_charge_kobo === summary.service &&
      report.tips_kobo === summary.tips &&
      report.card_kobo === summary.card &&
      report.cash_kobo === summary.cash &&
      report.transfer_kobo === summary.transfer &&
      report.covers === summary.covers &&
      report.bills === summary.bills,
    JSON.stringify(report ?? null),
  );

  // The card slip (card tips included), most of the cash to the bank, then the blind count.
  await fact('fgm', 'enter card slip', formatRupees(summary.card), () => saveSlip(date, typed(summary.card)));
  const before = await serviceRpc<number>('expected_cash', { p_outlet: floorOutlet, p_date: date });
  const bankIt = Math.max(
    0,
    Math.min(Math.floor((summary.cash * 0.7) / 10_000) * 10_000, Math.floor((before - 500_000) / 10_000) * 10_000),
  );
  if (bankIt > 0)
    await fact('fgm', 'enter banking', `${formatRupees(bankIt)} to the bank`, () =>
      saveBanking(date, typed(bankIt), `SC-DEP-${date.replace(/-/g, '')}`),
    );
  const expected = await serviceRpc<number>('expected_cash', { p_outlet: floorOutlet, p_date: date });
  const off = FLOOR_COUNT_PLAN[d]! * 100;
  const counted = expected + off;
  const count = await fact(
    'fgm',
    'count the cash (blind)',
    `counted ${formatRupees(counted)}${off ? ` (${formatRupees(Math.abs(off))} ${off < 0 ? 'short' : 'over'})` : ''}`,
    () => saveCount(date, typed(counted)),
  );
  expectThat(
    `Floor: ${date}'s count shows the difference the GM counted`,
    (count as { difference?: number } | undefined)?.difference === off,
    summarize(count).outcome,
  );
  if (Math.abs(off) > CASH_TOLERANCE * 100)
    await fact('fgm', 'explain cash difference', 'Change given wrongly at the bar', () =>
      saveCashNote(date, 'Change given wrongly at the bar'),
    );

  // A table seated after the count is the next day's (not on Sunday: the week ends there).
  let late: string | null = null;
  if (d < 6) {
    clock(date, '22:30');
    const t = FT[TABLES - 1]!;
    const lines = [
      { dish_id: DISH_ID['Fresh lime soda']!, qty: 2, note: null },
      { dish_id: DISH_ID['Mineral water']!, qty: 1, note: null },
    ];
    const r = await fact(
      'waiter',
      'seat a table after the count',
      `${tableName(t.label)}, 2 guests: ${dishes(lines)}`,
      () => sendStaffOrder({ table: t.id, lines, covers: 2, note: '', key: randomUUID() }),
    );
    if (r?.ok) {
      late = r.visit_id;
      const v = await visitAs('waiter', late);
      expectThat(
        'Floor: a table seated after the count belongs to the next day',
        v.visit.business_date === plusDays(date, 1),
        `${tableName(t.label)} seated ${date} 22:30: business day ${v.visit.business_date}`,
      );
      carried = { date: v.visit.business_date, covers: v.visit.covers ?? 0 };
      if (night) night.lateTable = `${tableName(t.label)} → ${v.visit.business_date}`;
      await serveReady([]);
    }
  }

  clock(date, '22:40');
  const open = (await gates()).filter((g) => !g.ok);
  const closed = await fact('fgm', 'close the day', date, () => closeTheDay(date));
  expectThat(
    `Floor: ${date} closes from the bills`,
    !!closed?.ok,
    `${summarize(closed).outcome}; open gates: ${open.map((g) => `${g.key} (${g.detail ?? ''})`).join(', ') || 'none'}`,
  );
  const [sales] = await serviceSelect<{
    journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
  }>(
    `journal_entries?select=journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${floorOutlet}&business_date=eq.${date}&entry_type=eq.sales`,
  );
  const jl = sales?.journal_lines ?? [];
  const cr = (a: string) => jl.filter((l) => l.account_code === a).reduce((t, l) => t + l.credit_kobo, 0);
  const dr = (a: string) => jl.filter((l) => l.account_code === a).reduce((t, l) => t + l.debit_kobo, 0);
  const journalOk =
    !!sales &&
    cr('4000') === summary.dishes &&
    cr('2310') === summary.cgst &&
    cr('2320') === summary.sgst &&
    cr('2300') === 0 &&
    cr('4100') === summary.service &&
    cr('2400') === summary.tips &&
    dr('1010') === summary.card &&
    dr('1000') === summary.cash &&
    dr('1015') === summary.transfer &&
    dr('1020') === 0 &&
    dr('4900') === summary.discounts &&
    jl.reduce((t, l) => t + l.debit_kobo, 0) === jl.reduce((t, l) => t + l.credit_kobo, 0);
  expectThat(
    `Floor: ${date}'s sales entry posts the bills (4000, CGST, SGST, 4100, 2400 against card, cash and UPI clearing), balanced`,
    journalOk,
    jl
      .map(
        (l) =>
          `${l.account_code} ${l.debit_kobo ? `Dr ${formatRupees(l.debit_kobo)}` : `Cr ${formatRupees(l.credit_kobo)}`}`,
      )
      .join(', ') || 'no sales entry',
  );
  FLOOR_CLOSES[date] = { ...summary, expected, counted, closed: !!closed?.ok, journalOk };
  if (night) night.closed = !!closed?.ok;
  for (const name of [...soldOut]) {
    const r = await fact('cook', 'put a dish back on the menu', name, () => markDish(DISH_ID[name]!, true));
    if (r?.ok) soldOut.delete(name);
  }

  // The late table pays after the close: its bill is the next day's.
  if (late) {
    clock(date, '22:50');
    await payParties([{ size: 2, table: FT[TABLES - 1]!, guest: false, phones: [], waiter: 'waiter', visit: late }]);
  }
  if (night) {
    expectThat(
      `Floor: ${date}'s invoice numbers and change`,
      night.badInvoices.length === 0 && night.wrongChange.length === 0,
      `${night.bills} bills; numbers not ${invoiceCode}/<yy-yy>/<6 digits>: ${night.badInvoices.join(', ') || 'none'}; change worked out wrong: ${night.wrongChange.join(', ') || 'none'}`,
    );
    // The covers on the night's bills are the parties seated (plus last night's late table, whose day this is), not the plan read back.
    expectThat(
      `Floor: ${date} served 60 to 120 covers, and its bills count every one`,
      night.plannedCovers >= 60 && night.plannedCovers <= 120 && summary.covers === night.plannedCovers + carriedIn,
      `${summary.covers} covers on the bills; ${night.plannedCovers} seated in ${night.parties} parties${carriedIn ? `, plus ${carriedIn} from last night's late table` : ''}`,
      'medium',
    );
  }
}

/** The week's floor checks: every night closed, the tips owed, the invoice series, and the floor outlet's books. */
async function floorWeek() {
  const days = WEEK.slice(0, Number(process.env.SIM_DAYS ?? 7));
  const closes = await serviceSelect<{ business_date: string; closed_at: string | null }>(
    `day_closes?select=business_date,closed_at&outlet_id=eq.${floorOutlet}`,
  );
  const notClosed = days.filter((d) => !closes.find((c) => c.business_date === d)?.closed_at);
  expectThat(
    'Floor: every night of the week closed',
    notClosed.length === 0,
    notClosed.length ? `not closed: ${notClosed.join(', ')}` : `${days.length} nights closed`,
  );

  // The tips liability: what each close posted to 2400 (the bills' tips), less what was paid out of the till.
  await as(F.fgm);
  const owed = await tipsOwed(F.fgm.id, floorOutlet);
  const posted = days.reduce((t, d) => t + (FLOOR_CLOSES[d]?.closed ? (FLOOR_CLOSES[d]!.tips ?? 0) : 0), 0);
  const taken = [...PAID.values()]
    .filter((x) => days.includes(x.date) && FLOOR_CLOSES[x.date]?.closed)
    .reduce((t, x) => t + x.tips, 0);
  const paidOut = PAYOUTS.reduce((t, p) => t + p.amount, 0);
  expectThat(
    'Floor: the tips owed (2400) are the tips taken less the tips paid out',
    owed === posted - paidOut && posted === taken,
    `owed ${formatRupees(owed)}; tips on the closed days' bills ${formatRupees(taken)}, posted ${formatRupees(posted)}; paid out ${formatRupees(paidOut)} in ${PAYOUTS.length} payout(s)`,
  );
  const payouts = await serviceSelect<{
    idempotency_key: string;
    journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
  }>(
    `journal_entries?select=idempotency_key,journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${floorOutlet}&idempotency_key=like.${encodeURIComponent('tips:')}*`,
  );
  const payoutsOk =
    payouts.length === PAYOUTS.length &&
    PAYOUTS.every((p) => {
      const e = payouts.find((x) => x.idempotency_key === `tips:${floorOutlet}:${p.key}`);
      return (
        !!e &&
        e.journal_lines.filter((l) => l.account_code === '2400').reduce((t, l) => t + l.debit_kobo, 0) === p.amount &&
        e.journal_lines.filter((l) => l.account_code === '1000').reduce((t, l) => t + l.credit_kobo, 0) === p.amount
      );
    });
  expectThat(
    'Floor: each tips payout is one entry: 2400 debited, the till credited',
    payoutsOk,
    `${payouts.length} entries for ${PAYOUTS.length} payouts`,
  );

  // The invoice series: 1, 2, 3… in each financial year, no gap, no repeat, every paid bill numbered.
  const numbered = await serviceSelect<{
    id: string;
    invoice_no: string | null;
    invoice_fy: string | null;
    invoice_seq: number | null;
  }>(
    `visits?select=id,invoice_no,invoice_fy,invoice_seq&outlet_id=eq.${floorOutlet}&invoice_no=not.is.null&order=invoice_fy,invoice_seq`,
  );
  const paidVisits = await serviceSelect<{ id: string }>(`visits?select=id&outlet_id=eq.${floorOutlet}&status=eq.paid`);
  const years = [...new Set(numbered.map((v) => v.invoice_fy ?? '?'))];
  const gaps = years.flatMap((fy) => {
    const seqs = numbered.filter((v) => v.invoice_fy === fy).map((v) => v.invoice_seq ?? 0);
    return seqs.every((s, i) => s === i + 1) ? [] : [`${fy}: ${seqs.join(',')}`];
  });
  const misnumbered = numbered
    .filter(
      (v) =>
        v.invoice_no !== `${invoiceCode}/${(v.invoice_fy ?? '').slice(2)}/${String(v.invoice_seq).padStart(6, '0')}`,
    )
    .map((v) => v.invoice_no);
  const unnumbered = paidVisits.filter((v) => !numbered.some((n) => n.id === v.id)).length;
  expectThat(
    'Floor: invoice numbers run without a gap or a repeat in each financial year, and every paid bill has one',
    gaps.length === 0 &&
      misnumbered.length === 0 &&
      unnumbered === 0 &&
      new Set(numbered.map((v) => v.invoice_no)).size === numbered.length &&
      numbered.length === PAID.size,
    `${numbered.length} numbers in ${years.join(', ')} for ${PAID.size} bills paid; gaps: ${gaps.join('; ') || 'none'}; wrong form: ${misnumbered.join(', ') || 'none'}; paid without a number: ${unnumbered}`,
  );

  // The floor outlet's books: balanced and sealed.
  await as(F.faccountant);
  try {
    const tb = await trialBalance({ personId: F.faccountant.id }, floorOutlet);
    const dr = tb.reduce((t, r) => t + r.debit_kobo, 0),
      cr = tb.reduce((t, r) => t + r.credit_kobo, 0);
    expectThat(
      "Floor: the floor outlet's books balance",
      dr === cr && dr > 0,
      `debits ${formatRupees(dr)} = credits ${formatRupees(cr)}`,
    );
    const s = await seal({ personId: F.faccountant.id }, floorOutlet);
    expectThat(
      "Floor: the floor outlet's tamper seal holds",
      s.brokenAt === null,
      s.brokenAt === null ? 'every entry checks out' : `broken at entry ${s.brokenAt}`,
    );
  } catch (e) {
    expectThat("Floor: the floor outlet's books balance", false, (e as Error).message);
  }
}

/* ------------------------------------------------------------------ the week */

describe(`A week at ${OUTLET}`, () => {
  beforeAll(() => {
    psql(`
      create schema if not exists kanjo_sim;
      create table if not exists kanjo_sim.clock (id int primary key default 1, at timestamptz);
      insert into kanjo_sim.clock (id, at) values (1, null) on conflict (id) do update set at = null;
      create or replace function kanjo_sim.pre_request() returns void language plpgsql security definer as $$
      declare t timestamptz;
      begin
        select at into t from kanjo_sim.clock where id = 1;
        if t is not null then perform set_config('kanjo.test_clock', t::text, true); end if;
      end $$;
      grant usage on schema kanjo_sim to anon, authenticated, service_role;
      grant execute on function kanjo_sim.pre_request() to anon, authenticated, service_role;
      alter role authenticator set pgrst.db_pre_request = 'kanjo_sim.pre_request';
      notify pgrst, 'reload config';
    `);
    vi.useFakeTimers({ toFake: ['Date'] });
    // The app signs a five-minute token per request from the (simulated) clock, but the test database checks it against
    // the real one. Here, and only in this simulation, each person token is re-signed with real times on its way out.
    const realSeconds = () => Math.floor((performance.timeOrigin + performance.now()) / 1000);
    const b64 = (b: Buffer) => b.toString('base64url');
    const previous = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (init?.headers && url.startsWith(process.env.SUPABASE_URL!)) {
        const h = new Headers(init.headers);
        const auth = h.get('authorization');
        if (auth?.startsWith('Bearer eyJ')) {
          const [head, body] = auth.slice(7).split('.');
          const claims = JSON.parse(Buffer.from(body!, 'base64url').toString());
          if (claims.role === 'authenticated') {
            const now = realSeconds();
            const nb = b64(Buffer.from(JSON.stringify({ ...claims, iat: now, exp: now + 300 })));
            const sig = b64(createHmac('sha256', process.env.SUPABASE_JWT_SECRET!).update(`${head}.${nb}`).digest());
            h.set('authorization', `Bearer ${head}.${nb}.${sig}`);
            init = { ...init, headers: h };
          }
        }
      }
      return previous(input, init);
    }) as typeof fetch;
    delete process.env.ANTHROPIC_API_KEY; // people type their bills; the assistant switches the key on for its own call
    buildOutlet();
    if (FLOOR) {
      process.env.KANJO_LIVE = 'off'; // the floor's screens are read through their feeds here; nothing listens for pings
      buildFloorOutlet();
    }
  });

  afterAll(() => {
    if (FLOOR) {
      if (previousLive === undefined) delete process.env.KANJO_LIVE;
      else process.env.KANJO_LIVE = previousLive;
    }
    vi.useRealTimers();
    psql(
      `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config'; drop schema if exists kanjo_sim cascade;`,
    );
  });

  it(
    'runs Monday to Sunday',
    async () => {
      await new Promise((r) => setTimeout(r, 1500)); // PostgREST picks up the simulated clock
      if (FLOOR) await stage('floor setup', () => setUpFloor());
      for (const [d, date] of WEEK.slice(0, Number(process.env.SIM_DAYS ?? 7)).entries()) {
        today = date;
        dayIx = d;
        await stage('settlement', () => morning(d));
        // Thursday's close happens Friday morning before the 11:00 lock.
        if (d === 4) {
          await stage('late close', () => closeDay(WEEK[3]!, 3, { date, hm: '10:30' }));
          today = date;
        }
        // Saturday's close is attempted Sunday 11:30, after the lock: refused, the owner unlocks, the GM closes.
        if (d === 6) {
          const sat = WEEK[5]!;
          clock(date, '11:30');
          const tried: any = await act(
            'gm',
            'close the day',
            `${sat} (next day 11:30, after the lock)`,
            () => closeTheDay(sat),
            'refuse',
          );
          if (!tried?.ok) {
            await act(
              'gm',
              'enter sales report on a locked day',
              `${sat} before the owner unlocks`,
              async () => {
                const fd = new FormData();
                fd.set(
                  'input',
                  JSON.stringify({
                    source: 'typed',
                    raw: '',
                    gross: '10000',
                    discounts: '0',
                    taxes: '0',
                    covers: '1',
                    bills: '1',
                    card: '10000',
                    cash: '0',
                    transfer: '0',
                    guestCredit: '',
                    voids: [],
                  }),
                );
                fd.set('date', sat);
                return saveSalesReport(fd);
              },
              'refuse',
            );
            await act('gm', 'unlock a day', sat, () => unlockTheDay(sat, 'Closing late'), 'refuse');
            await act('owner', 'unlock the day', `${sat}: GM was off, closing late`, () =>
              unlockTheDay(sat, 'GM was off on Saturday night, closing late'),
            );
            await stage('unlocked close', () => closeDay(sat, 5, { date, hm: '11:45' }));
          }
          today = date;
        }
        const approved = (await stage('ordering', () => ordering())) ?? [];
        await stage('admin', () => admin(d));
        await stage('requests and costs', () => requestsAndCosts(d));
        const count = (await stage('receiving', () => receivingDay(d, approved))) ?? 0;
        clock(today, '13:30');
        await stage('exception review', () => resolveAllExceptions('midday review'));
        await stage('payments', () => payments(d));
        await stage('role checks', () => probes(d));
        await stage('edge cases', () => edgeCases(d));
        await stage(ASSISTANT_NAME, () => askAssistant());
        if (FLOOR) {
          await stage('floor service', () => floorNight(d, date));
          await stage('floor close', () => floorClose(d, date));
        }
        if (d !== 3 && d !== 5) await stage('close', () => closeDay(date, d, { date, hm: '23:15' }));
        clock(today, '23:50');
        await checks(`${DAYNAME[d]} night`);
        await as(P.owner);
        const status = await dayStatus({ personId: P.owner.id }, outlet, date).catch(() => null);
        CHECKS.push({ date, check: `${DAYNAME[d]}: bills received`, ok: count >= BILLS_MIN, detail: `${count} bills` });
        if (status)
          CHECKS.push({ date, check: `${DAYNAME[d]}: day state at midnight`, ok: true, detail: (status as any).state });
      }

      // Monday after: Sunday's settlement, and a final look.
      today = plusDays(WEEK[6]!, 1);
      dayIx = 0;
      clock(today, '09:30');
      const sun = CLOSES[WEEK[6]!];
      if (sun?.card)
        await act('accountant', 'enter card settlement', `${WEEK[6]}: card ${rs(sun.card as number)}`, () =>
          enterSettlement(
            WEEK[6]!,
            String((sun.card as number) - Math.round((sun.card as number) * 0.005)),
            String(Math.round((sun.card as number) * 0.005)),
            'CARD-SET-7',
          ),
        );
      if (sun?.transfer)
        await act('accountant', 'enter UPI settlement', `${WEEK[6]}: UPI ${rs(sun.transfer as number)}, no fee`, () =>
          enterUpiSettlement(WEEK[6]!, String(sun.transfer), '', 'UPI-SET-7'),
        );
      // Days closed the next morning get their settlement once closed.
      for (const date of [WEEK[3]!, WEEK[5]!]) {
        const c = CLOSES[date];
        if (c?.closed && c.card)
          await act('accountant', 'enter card settlement', `${date} (closed late): card ${rs(c.card as number)}`, () =>
            enterSettlement(
              date,
              String((c.card as number) - Math.round((c.card as number) * 0.005)),
              String(Math.round((c.card as number) * 0.005)),
              `CARD-SET-L-${date}`,
            ),
          );
        if (c?.closed && c.transfer)
          await act(
            'accountant',
            'enter UPI settlement',
            `${date} (closed late): UPI ${rs(c.transfer as number)}, no fee`,
            () => enterUpiSettlement(date, String(c.transfer), '', `UPI-SET-L-${date}`),
          );
      }
      // A payment retried after it went through (a refresh and resubmit) must not pay twice.
      {
        await as(P.owner);
        const open = (await dues(P.owner.id, outlet)).find((x) => x.outstanding > 0);
        if (open) {
          const key = randomUUID();
          const mk = () => {
            const fd = new FormData();
            fd.set('key', key);
            fd.set('supplierId', open.supplier_id);
            fd.set('method', 'bank');
            fd.set('reference', 'NEFT/RETRY');
            fd.set('allocations', JSON.stringify([{ documentId: open.document_id, amount: typed(open.outstanding) }]));
            fd.set('proof', photo('transfer.png'));
            return fd;
          };
          await act('owner', 'pay supplier', `${open.supplierName}: ${formatRupees(open.outstanding)}`, () =>
            paySupplier(mk()),
          );
          await act(
            'owner',
            'pay supplier again (same payment, resubmitted)',
            `${open.supplierName}`,
            () => paySupplier(mk()),
            'route',
          );
          const after = (await dues(P.owner.id, outlet)).find((x) => x.document_id === open.document_id);
          CHECKS.push({
            date: today,
            check: 'Resubmitted payment pays once',
            ok: (after?.paid_kobo ?? 0) <= open.amount_kobo,
            detail: `paid ${formatRupees(after?.paid_kobo ?? 0)} of ${formatRupees(open.amount_kobo)}`,
          });
        }
      }
      // Stress: 100 bills in four waves of 25 submitted at the same moment, from two receivers' phones.
      clock(today, '12:00');
      const STRESS: { wave: number; ms: number[]; ok: number; failed: string[]; wallMs: number }[] = [];
      for (let wave = 1; wave <= 4; wave++) {
        const plans: BillPlan[] = Array.from({ length: 25 }, () => {
          const sup = pick(['veg', 'dairy', 'fish', 'meat', 'drinks'] as SupKey[]);
          return {
            by: 'receiver' as Role,
            sup,
            lines: [lineFor(sup, [-0.02, 0.03], [1, 4])],
            scenario: 'stress',
            mode: 'credit' as const,
          };
        });
        await as(P.receiver);
        const t0 = performance.now();
        const res = await Promise.allSettled(
          plans.map(async (plan) => {
            const s0 = performance.now();
            const spec = {
              by: P.receiver,
              supplierId: S[plan.sup],
              invoice: `STRESS-${wave}-${invoiceSeq++}`,
              lines: plan.lines,
              mode: 'credit' as const,
            };
            const s = await startBill(spec);
            const r = await submitBill(detailsFor(spec, s.documentId));
            return { r, ms: performance.now() - s0 };
          }),
        );
        const wallMs = Math.round(performance.now() - t0);
        const row = { wave, ms: [] as number[], ok: 0, failed: [] as string[], wallMs };
        for (const x of res) {
          if (x.status === 'fulfilled') {
            row.ms.push(Math.round(x.value.ms));
            if ((x.value.r as any).kind === 'posted' || (x.value.r as any).kind === 'exception') row.ok++;
            else row.failed.push(summarize(x.value.r).outcome);
          } else row.failed.push(String((x.reason as Error)?.message ?? x.reason).slice(0, 160));
        }
        STRESS.push(row);
        progress(`STRESS wave ${wave}: ${row.ok}/25 ok in ${wallMs} ms; failures: ${row.failed.join(' | ')}`);
        if (row.failed.length)
          finding(
            'high',
            `Stress wave ${wave}: ${row.failed.length} of 25 bills failed`,
            row.failed.slice(0, 3).join(' | '),
          );
      }
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, 'stress.json'), JSON.stringify(STRESS, null, 2));
      await resolveAllExceptions('after stress');
      await checks('End of week');
      if (FLOOR) await stage('floor checks', () => floorWeek());
      await as(P.owner);
      const states: Record<string, string> = {};
      for (const date of WEEK)
        states[date] = (
          (await dayStatus({ personId: P.owner.id }, outlet, date).catch(() => ({ state: 'unknown' }))) as any
        ).state;

      // What the database itself recorded: the audit log per person and action.
      const audit = await serviceSelect<{ actor: string | null; action: string }>(
        `audit_log?select=actor,action&limit=20000`,
      );
      const names = new Map(TEAM.map((t) => [P[t.key].id, P[t.key].name]));
      const auditCounts: Record<string, Record<string, number>> = {};
      for (const a of audit) {
        if (!a.actor || !names.has(a.actor)) continue;
        const who = names.get(a.actor)!;
        auditCounts[who] ??= {};
        auditCounts[who]![a.action] = (auditCounts[who]![a.action] ?? 0) + 1;
      }
      // The owner's team activity: the accountant's reconciliation and adjustment work must be there.
      const feed = await activity(outlet, P.owner.id, P.accountant.id, 30, 1000);
      const booksRows = feed.filter((f: any) => f.kind === 'books' || /adjustment/i.test(f.title));
      const titles = [...new Set(booksRows.map((f: any) => f.title))];
      const feedOk = [
        'Entered the bank balance',
        /(Pasted|Imported) the bank statement/,
        'Matched a payment to the bank statement',
        'Entered a supplier statement',
        'Proposed an adjustment',
      ].every((t) => titles.some((x) => (typeof t === 'string' ? x === t : t.test(x))));
      CHECKS.push({
        date: today,
        check: `Team activity shows ${P.accountant.name}'s books work`,
        ok: feedOk,
        detail: `${booksRows.length} rows: ${titles.join(', ')}`,
      });
      if (!feedOk)
        finding('low', "Team activity misses the accountant's reconciliation work", titles.join(', ') || 'none');
      const FEED = feed.map((f: any) => ({
        at: f.at,
        who: names.get(f.person_id) ?? f.person_id,
        kind: f.kind,
        title: f.title,
        detail: f.detail,
      }));
      const entryCount = await serviceSelect<{ id: number; entry_type: string; business_date: string }>(
        `journal_entries?select=id,entry_type,business_date&outlet_id=eq.${outlet}&limit=5000`,
      );

      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, 'activity.jsonl'), LOG.map((e) => JSON.stringify(e)).join('\n'));
      fs.writeFileSync(
        path.join(OUT, 'summary.json'),
        JSON.stringify(
          {
            week: WEEK,
            team: TEAM.map((t) => ({ key: t.key, name: t.name, role: t.role, duties: t.duties })),
            suppliers: SUP_KEYS.map((k) => ({ key: k, ...SUPPLIERS[k], items: undefined })),
            bills: BILLS,
            closes: CLOSES,
            checks: CHECKS,
            findings: FINDINGS,
            states,
            auditCounts,
            accountantFeed: FEED,
            entries: entryCount,
            claudeCalls: claude.seen.length,
            ...(FLOOR
              ? {
                  floor: {
                    business: FLOOR_BUSINESS,
                    outlet: FLOOR_OUTLET,
                    team: FLOOR_TEAM.map((t) => ({ key: t.key, name: t.name, role: t.role, duties: t.duties })),
                    nights: NIGHTS,
                    closes: FLOOR_CLOSES,
                    payouts: PAYOUTS.map(({ date, amount }) => ({ date, amount })),
                    billsPaid: PAID.size,
                  },
                }
              : {}),
          },
          null,
          2,
        ),
      );
      console.log(
        `\nWEEK SIM: ${LOG.length} actions, ${BILLS.length} bills, ${FINDINGS.length} findings, ${CHECKS.filter((c) => !c.ok).length} failed checks. Day states: ${JSON.stringify(states)}`,
      );
      expect(LOG.length).toBeGreaterThan(100);
      if (FLOOR) {
        const floorChecks = CHECKS.filter((c) => c.check.startsWith('Floor:'));
        console.log(
          `FLOOR: ${NIGHTS.length} nights, ${NIGHTS.reduce((t, n) => t + n.plannedCovers, 0)} covers, ${PAID.size} bills, ${floorChecks.filter((c) => !c.ok).length} of ${floorChecks.length} floor checks failed.`,
        );
        // The floor's evidence: every floor check holds, and nothing on the floor crashed, was refused unexpectedly or allowed when it shouldn't be.
        expect(floorChecks.length).toBeGreaterThanOrEqual(NIGHTS.length * 7); // seven a night at least, from the report to the invoices
        expect(floorChecks.filter((c) => !c.ok).map((c) => `${c.date} ${c.check}: ${c.detail}`)).toEqual([]);
        expect(
          FINDINGS.filter((f) => f.severity === 'high' && /^(Floor: |The floor )/.test(f.title)).map(
            (f) => `${f.day} ${f.title}: ${f.detail}`,
          ),
        ).toEqual([]);
      }
    },
    FLOOR ? 3_600_000 : 1_800_000,
  );
});
