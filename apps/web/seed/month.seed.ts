import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_POLICY, formatRupees, moneyParts, parsePosText } from '@kanjo/core';
import { as, settle } from '../test/support/next';
import { serviceRpc, serviceSelect } from '../test/support/rest';
import { detailsFor, startBill, totalOf } from '../test/support/bills';
import { photo } from '../test/support/photos';
import type { Person } from '../test/support/world';
import { submitBill } from '@/app/(app)/receive/actions';
import { decideOrder, didntCome, placeOrders, sentToSupplier } from '@/app/(app)/orders/actions';
import { resolveException } from '@/app/(app)/exceptions/actions';
import { sendCost, sendRequest, sendSpend } from '@/app/(app)/record/actions';
import { decideRequest, markRequestDone } from '@/app/(app)/requests/actions';
import { judgeCost, payBack, sendCostOn } from '@/app/(app)/costs/actions';
import { changeDueDate, payAnAdvance, paySupplier } from '@/app/(app)/payments/actions';
import {
  approveCashDifference,
  closeTheDay,
  enterSettlement,
  enterUpiSettlement,
  giveVoidReason,
  saveBanking,
  saveCashNote,
  saveCount,
  saveSalesReport,
  saveSlip,
} from '@/app/(app)/close/actions';
import { unlockTheDay } from '@/app/(app)/today/actions';
import { endAccess, newPerson } from '@/app/(app)/people/actions';
import { judgeSupplier, proposeSupplier } from '@/app/(app)/suppliers/actions';
import { proposeLimits, signLimits } from '@/app/(app)/limits/actions';
import { decide, propose } from '@/app/(app)/adjustments/actions';
import {
  explainDifference,
  explainStatementLine,
  matchIncoming,
  matchStatementLine,
  pasteStatement,
  readSettlementFile,
  recordPlatformPayout,
  recordSettlements,
  saveBankBalance,
  saveBillGst,
  saveInputCredit,
  savePlatformTerms,
  saveStockCount,
  saveSupplierStatement,
  saveTallyLedgers,
  signTheMonth,
} from '@/app/(app)/reconcile/actions';
import { closeState } from '@/server/close';
import { dues } from '@/server/payments';
import { seal, trialBalance } from '@/server/books';
import { bankView } from '@/server/accountant';
import { unmatchedMoneyIn } from '@/server/money-in';
import { runDailySummaries } from '@/server/summary';

// A month of sample data at one outlet, "Daroma Cafe": the whole of last month and this month up to today, driven
// through the app's own server actions as each person (the head chef orders, the receivers take in bills, the GM
// approves and closes each night, the owner pays and decides, the accountant settles, reconciles and signs the month).
// The database clock and the app's clock move together through each day, so the 11:00 lock, due dates and the tamper
// seal behave as they would have. Last month ends counted, reconciled and signed by both, so every month report
// exports as final; today is left with something waiting for each person.
//
//   npm run seed:month -w @kanjo/web            into the local dev database
//   SEED_TARGET=test npm run seed:month -w @kanjo/web   onto a freshly reset test stack, to try it

/* ------------------------------------------------------------------ setup */

const DB = inject('seedDb');
// SEED_TARGET=hosted: the hosted project's existing outlet, its owner, and one GM, accountant and staff member hired here.
const HOSTED = DB === 'hosted';
const psql = (sql: string) =>
  (HOSTED
    ? execFileSync('node', [fileURLToPath(new URL('./remote-sql.mjs', import.meta.url))], {
        input: sql,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    : execFileSync('docker', ['exec', '-i', DB, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], {
        input: sql,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
  ).trim();
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const plusDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => iso.split('-').reverse().join('/');

// Today's business date in India by the real clock (the day turns at 06:00), read before the clock is taken over.
const REAL_NOW = new Date();
const ist = new Date(REAL_NOW.getTime() + 5.5 * 3_600_000 - 6 * 3_600_000);
const END = ist.toISOString().slice(0, 10);
const REAL_HM = new Date(REAL_NOW.getTime() + 5.5 * 3_600_000).toISOString().slice(11, 16);
const REAL_DATE = new Date(REAL_NOW.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const MONTH = (() => {
  const d = new Date(`${END}T12:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
})();
const MONTH_END = (() => {
  const d = new Date(`${MONTH}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
})();
const DAYS: string[] = [];
for (let d = MONTH; d <= END; d = plusDays(d, 1)) DAYS.push(d);
const N = DAYS.length;
const dowOf = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 Monday .. 7 Sunday
const domOf = (date: string) => Number(date.slice(8));

// A seeded random source: the same month every time it is loaded on the same day.
let seed = 20261101;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
const typed = (k: number) => (k % 100 ? (k / 100).toFixed(2) : String(k / 100));
const grouped = (k: number) => {
  const p = moneyParts(k);
  return `${p.sign ? '-' : ''}${p.whole}${p.fraction ? `.${p.fraction}` : ''}`;
};
const printed = (k: number) => {
  const p = moneyParts(k);
  return `${p.sign ? '-' : ''}${p.whole}.${p.fraction || '00'}`;
};
const rs = (rupees: number) => formatRupees(Math.round(rupees * 100));
const round = (n: number, to = 1) => Math.max(to, Math.round(n / to) * to);

const NO_ORDER_LIMIT = DEFAULT_POLICY.noOrderLimit / 100;
const MAJOR = DEFAULT_POLICY.majorAmount / 100;
const CASH_TOLERANCE = DEFAULT_POLICY.cashTolerance / 100;
const CASH_GM_LIMIT = DEFAULT_POLICY.cashGmLimit / 100;

const OUTLET_NAME = process.env.SEED_OUTLET_NAME || 'Daroma Cafe';
const OUTLET_CITY = 'Bandra West, Mumbai';
const SEED_OUTLET = '11111111-1111-1111-1111-111111111111'; // the seed's first outlet: its business and its people are reused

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
    name: 'Pali Hill Dairy',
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
      ['Cold brew concentrate (5 L)', 1900],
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
      ['Coffee beans (kg)', 1150],
      ['Sugar (50kg bag)', 2300],
    ],
  },
  gas: { name: 'Bandra Gas Agency', contact: 'Imran', terms: 0, items: [['LPG cylinder (19 kg)', 1780]] },
};
const SUP_KEYS = Object.keys(SUPPLIERS) as SupKey[];
const RICE = 'Basmati rice (25kg bag)';

type Role = 'owner' | 'accountant' | 'gm' | 'receiver' | 'chef' | 'receiver2';
// The seed's own people (supabase/seed.sql): they keep their phone numbers and PINs.
const P: Record<string, Person> = {
  owner: { id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'Vikram Mehta', phone: '', pin: '', role: 'owner' },
  accountant: {
    id: 'aaaaaaaa-0000-0000-0000-000000000002',
    name: 'Priya Nair',
    phone: '',
    pin: '',
    role: 'accountant',
  },
};
const MEMBERS: [Role, string, string][] = [
  ['owner', 'owner', '{}'],
  ['accountant', 'accountant', '{}'],
];
// The GM and the staff work at one outlet only (the app opens them there), so this outlet gets its own, hired by the
// owner the day before the month starts.
const HIRES: [Role, string, string, string[]][] = HOSTED
  ? // One of each: the staff member orders and receives (every staff member does), so the chef is the receiver too.
    [
      ['accountant', 'Priya Nair', 'accountant', []],
      ['gm', 'Ananya Desai', 'gm', []],
      ['receiver', 'Rohit Pawar', 'staff', ['receiving', 'ordering']],
    ]
  : [
      ['gm', 'Ananya Desai', 'gm', []],
      ['receiver', 'Rohit Pawar', 'staff', ['receiving']],
      ['chef', 'Farid Qureshi', 'staff', ['ordering']],
    ];
let phoneSeq = 0;
const newPhone = () =>
  `+9198${String(parseInt(outlet.replace(/-/g, '').slice(0, 7), 16) % 1_000_000).padStart(6, '0')}${String(10 + phoneSeq++)}`;
async function hire(key: string, name: string, role: string, duties: string[]) {
  const phone = newPhone();
  await act('owner', 'add a person', () => newPerson(name, role, duties, '', phone, 'IN'));
  const [row] = await serviceSelect<{ id: string }>(`people?select=id&phone=eq.${encodeURIComponent(phone)}`);
  if (row)
    P[key] = {
      id: row.id,
      name,
      phone,
      pin: '',
      role: (key === 'receiver2' || key === 'temp' ? 'receiver' : key) as Person['role'],
    };
  return !!row;
}
const receivers = (): Role[] => (P.receiver2 ? ['receiver', 'receiver2'] : ['receiver']);

let outlet = '';
const S = {} as Record<SupKey, string>;
const lastPrice = new Map<string, number>();
for (const k of SUP_KEYS) for (const [item, price] of SUPPLIERS[k].items) lastPrice.set(`${k}|${item}`, price);

/* ------------------------------------------------------------------ clock */

let today = DAYS[0]!;
function clock(date: string, hm: string) {
  // Never later than the real moment: today's entries stay in the past.
  if (date > REAL_DATE || (date === REAL_DATE && hm > REAL_HM)) {
    date = REAL_DATE;
    hm = REAL_HM;
  }
  const iso = `${date}T${hm}:00+05:30`;
  psql(`update kanjo_sim.clock set at = ${q(iso)};`);
  vi.setSystemTime(new Date(iso));
}

/* ------------------------------------------------------------------ the log */

const DONE: Record<string, number> = {};
const FAILS: string[] = [];
const say = (line: string) => process.stdout.write(`${line}\n`);

/** Does one thing as one person. A refusal or a crash is noted and the month carries on. */
async function act<T>(
  role: Role,
  what: string,
  run: () => Promise<T>,
  expected: 'ok' | 'any' = 'ok',
): Promise<T | undefined> {
  await as(P[role]!, { outlet });
  try {
    const r = await run();
    await settle();
    const refused =
      !!r &&
      typeof r === 'object' &&
      (('ok' in r && (r as { ok: unknown }).ok === false) ||
        ('kind' in r && ['invalid', 'error', 'refused'].includes(String((r as { kind: unknown }).kind))));
    if (refused && expected === 'ok')
      FAILS.push(
        `${today} ${role}: ${what}: ${String((r as { message?: string }).message ?? 'refused').slice(0, 200)}`,
      );
    else DONE[what] = (DONE[what] ?? 0) + 1;
    return r;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/^NEXT_REDIRECT/.test(m)) {
      DONE[what] = (DONE[what] ?? 0) + 1;
      return undefined;
    }
    FAILS.push(`${today} ${role}: ${what}: ERROR ${m.slice(0, 240)}`);
    return undefined;
  }
}
async function stage<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    FAILS.push(`${today} stage "${name}": ERROR ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`);
    return undefined;
  }
}
const form = (fields: Record<string, string | File | null>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null) fd.set(k, v);
  return fd;
};

/* ------------------------------------------------------------------ the outlet */

/** Hosted: the outlet the owner already made, its owner backdated to before the month, and the suppliers. */
function takeHostedOutlet() {
  const found = psql(`select id from public.outlets where name = ${q(OUTLET_NAME)}`)
    .split('\n')
    .filter(Boolean);
  if (found.length !== 1) throw new Error(`Expected one outlet named "${OUTLET_NAME}", found ${found.length}.`);
  outlet = found[0]!;
  const [ownerId, ownerName] = psql(
    `select p.id || '|' || p.display_name from public.memberships m join public.people p on p.id = m.person_id
      where m.outlet_id = ${q(outlet)} and m.role = 'owner' and m.ended_at is null limit 1`,
  ).split('|');
  if (!ownerId) throw new Error(`"${OUTLET_NAME}" has no owner.`);
  P.owner = { id: ownerId, name: ownerName ?? 'Owner', phone: '', pin: '', role: 'owner' };
  delete P.accountant; // hired by the owner, like the GM and the staff member
  if (psql(`select count(*) from public.journal_entries where outlet_id = ${q(outlet)}`) !== '0')
    throw new Error(`"${OUTLET_NAME}" already has entries: the month loads only into an outlet with none.`);
  for (const k of SUP_KEYS) S[k] = randomUUID();
  psql(`
    update public.memberships set active_from = ${q(plusDays(MONTH, -31))} where outlet_id = ${q(outlet)} and role = 'owner';
    update public.outlets set city = ${q(OUTLET_CITY)} where id = ${q(outlet)} and city is null;
    insert into public.suppliers (id, outlet_id, name, phone, contact_name, supplies, payment_terms_days) values
      ${SUP_KEYS.map((k, i) => `(${q(S[k])}, ${q(outlet)}, ${q(SUPPLIERS[k].name)}, '+91982001231${i}', ${q(SUPPLIERS[k].contact)}, ${q(k)}, ${SUPPLIERS[k].terms})`).join(',\n      ')};
  `);
}

/** Hosted: the opening balances, posted once the accountant has been hired. */
function openingBalances() {
  psql(`
    set kanjo.test_clock = ${q(`${plusDays(MONTH, -1)} 20:00+05:30`)};
    select public.post_entry(${q(outlet)}, public.business_date_for(public.kanjo_now()), 'opening', 'Opening balances', ${q(`opening:${outlet}`)},
      '[{"account":"1000","debit":5000000},{"account":"1020","debit":250000000},{"account":"3900","credit":255000000}]', 'posting-1.0', ${q(P.accountant!.id)});
    reset kanjo.test_clock;
  `);
}

/** Hosted: a PIN of its own for each person hired here, so they can sign in. Printed once, at the end. */
function givePins() {
  const pins: [string, Person][] = [];
  for (const key of ['gm', 'accountant', 'receiver']) {
    const p = P[key];
    if (!p) continue;
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    psql(
      `update public.people set pin_hash = extensions.crypt(${q(pin)}, extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = false where id = ${q(p.id)};`,
    );
    pins.push([pin, p]);
  }
  say('\nSign-in (phone and PIN) for the people hired here:');
  for (const [pin, p] of pins)
    say(`  ${(p.role === 'receiver' ? 'staff' : p.role).padEnd(10)} ${p.name.padEnd(14)} ${p.phone}  PIN ${pin}`);
}

function buildOutlet() {
  if (HOSTED) return takeHostedOutlet();
  outlet = randomUUID();
  for (const k of SUP_KEYS) S[k] = randomUUID();
  const openAt = `${plusDays(MONTH, -1)} 20:00+05:30`;
  psql(`
    -- Any earlier outlet of this name keeps its data under another name, so there is one Daroma Cafe to pick.
    update public.outlets set name = name || ' (earlier data)' where name = ${q(OUTLET_NAME)};
    insert into public.outlets (id, name, business_id, city)
      select ${q(outlet)}, ${q(OUTLET_NAME)}, business_id, ${q(OUTLET_CITY)} from public.outlets where id = ${q(SEED_OUTLET)};
    insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
      ${MEMBERS.map(([key, role, duties]) => `(${q(P[key]!.id)}, ${q(outlet)}, ${q(role)}, ${q(duties)}, ${q(plusDays(MONTH, -31))})`).join(',\n      ')};
    insert into public.suppliers (id, outlet_id, name, phone, contact_name, supplies, payment_terms_days) values
      ${SUP_KEYS.map((k, i) => `(${q(S[k])}, ${q(outlet)}, ${q(SUPPLIERS[k].name)}, '+91982001231${i}', ${q(SUPPLIERS[k].contact)}, ${q(k)}, ${SUPPLIERS[k].terms})`).join(',\n      ')};
    set kanjo.test_clock = ${q(openAt)};
    select public.post_entry(${q(outlet)}, public.business_date_for(public.kanjo_now()), 'opening', 'Opening balances', ${q(`opening:${outlet}`)},
      '[{"account":"1000","debit":5000000},{"account":"1020","debit":250000000},{"account":"3900","credit":255000000}]', 'posting-1.0', ${q(P.accountant!.id)});
    reset kanjo.test_clock;
  `);
  if (!psql(`select count(*) from public.outlets where id = ${q(outlet)}`).startsWith('1'))
    throw new Error('The outlet was not created: is the seed loaded (supabase db reset)?');
}

/* ------------------------------------------------------------------ the till */

const till = async () => (await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: today })) / 100;
const cashIfAffordable = async (amount: number, want: boolean): Promise<'cash' | 'credit'> =>
  want && (await till()) >= amount + 3_000 ? 'cash' : 'credit';

/* ------------------------------------------------------------------ receiving */

const usedInvoices: { sup: SupKey; invoice: string }[] = [];
let invoiceSeq = 4100;
type Lines = [string, number, number][];
interface BillPlan {
  by: Role;
  sup: SupKey;
  lines: Lines;
  mode?: 'credit' | 'cash';
  orderId?: number | null;
  invoice?: string;
  billDate?: string;
  photos?: ('bill_photo' | 'goods_photo')[];
  duplicateOverride?: boolean;
  typedTotal?: number;
  what: string;
}

function lineFor(
  sup: SupKey,
  drift: [number, number] = [-0.03, 0.05],
  qty: [number, number] = [1, 10],
): [string, number, number] {
  const [item] = pick(SUPPLIERS[sup].items);
  const base = lastPrice.get(`${sup}|${item}`)!;
  return [item, int(...qty), round(base * (1 + drift[0] + rand() * (drift[1] - drift[0])))];
}
const distinct = (lines: Lines) => lines.filter((l, i, a) => a.findIndex((x) => x[0] === l[0]) === i);

async function receive(plan: BillPlan) {
  const invoice = plan.invoice ?? `${plan.sup.toUpperCase()}-${invoiceSeq++}`;
  const spec = {
    by: P[plan.by]!,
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
  const r: any = await act(
    plan.by,
    `receive bill (${plan.what})`,
    async () => {
      await as(P[plan.by]!, { outlet });
      const s = await startBill({ ...spec, by: { ...spec.by } });
      await as(P[plan.by]!, { outlet }); // startBill signs in without the outlet; pick it again
      documentId = s.documentId;
      return submitBill({
        ...detailsFor(spec, documentId),
        ...(plan.duplicateOverride ? { duplicateOverride: true } : {}),
      });
    },
    'any',
  );
  if (r?.kind === 'posted') for (const [item, , price] of plan.lines) lastPrice.set(`${plan.sup}|${item}`, price);
  if (r?.kind === 'posted' || r?.kind === 'exception') usedInvoices.push({ sup: plan.sup, invoice });
  return { r, documentId, invoice };
}

const openExceptions = () =>
  serviceSelect<{ id: number; assigned_role: string; document_id: number }>(
    `exceptions?select=id,assigned_role,document_id&outlet_id=eq.${outlet}&status=eq.open&order=id`,
  );
async function resolveAllExceptions(keep: number[] = []) {
  for (const x of await openExceptions()) {
    if (keep.includes(x.document_id)) continue;
    const role: Role = x.assigned_role === 'owner' ? 'owner' : 'gm';
    const choice = rand() < 0.08 ? 'reject' : role === 'owner' ? 'approve' : 'accept';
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
    await act(role, `${choice} a stopped bill`, () => resolveException(x.id, choice as any, note));
  }
}

/* ------------------------------------------------------------------ one day */

interface Close {
  net: number;
  card: number;
  upi: number;
  cash: number;
  swiggy: number;
  zomato: number;
  closed: boolean;
  cardSettled?: boolean;
  upiSettled?: boolean;
  swiggyPaid?: boolean;
  zomatoPaid?: boolean;
}
const CLOSES: Record<string, Close> = {};
// Rupees over (+) or short (−) at the night's count, by the day of the month: most nights exact, a few inside the
// tolerance, one the GM explains, one the owner approves too.
const offFor = (date: string) =>
  (({ 4: -300, 9: 200, 13: -800, 19: 150, 22: -2500, 27: -120 }) as Record<number, number>)[domOf(date)] ?? 0;
const LATE_CLOSE = new Set([12]); // closed the next morning, before the lock
const UNLOCKED = new Set([20]); // tried after the lock: the owner unlocks, then the GM closes
let cardRef = 0;

async function morning(i: number) {
  if (i >= N - 2) return; // the last two nights' card and UPI money hasn't arrived yet
  clock(today, '09:30');
  for (const date of DAYS.slice(0, i)) {
    const c = CLOSES[date];
    if (!c?.closed) continue;
    if (!c.cardSettled && c.card) {
      const fee = Math.round(c.card * 100 * 0.018),
        feeGst = Math.round(fee * 0.18),
        net = c.card * 100 - fee - feeGst;
      const utr = `AXIS${date.replace(/-/g, '')}${++cardRef}`;
      let ok = false;
      if (domOf(date) % 4 === 0) {
        // The acquirer's file, as it is downloaded: the day's card sales, the MDR and the GST on it.
        const fd = form({
          channel: 'card',
          file: new File(
            [
              [
                'Transaction Date,Settlement Date,UTR No,Payment Mode,Transaction Amount,MDR,GST on MDR,Net Amount',
                `${dmy(date)},${dmy(today)},${utr},Card,"${printed(c.card * 100)}",${(fee / 100).toFixed(2)},${(feeGst / 100).toFixed(2)},${(net / 100).toFixed(2)}`,
              ].join('\n'),
            ],
            'settlement.csv',
            { type: 'text/csv' },
          ),
        });
        await as(P.accountant!, { outlet });
        const pv: any = await readSettlementFile(fd).catch(() => null);
        const b = pv?.ok ? pv.batches?.[0] : null;
        if (b && !b.problems?.length)
          ok = !!(
            (await act('accountant', 'record a card settlement from the bank’s file', () =>
              recordSettlements([{ ...b, source: 'file' }]),
            )) as any
          )?.ok;
      }
      if (!ok)
        ok = !!(
          (await act('accountant', 'enter a card settlement', () =>
            enterSettlement(date, typed(c.card * 100 - fee), typed(fee), utr),
          )) as any
        )?.ok;
      c.cardSettled = ok;
    }
    if (!c.upiSettled && c.upi)
      c.upiSettled = !!(
        (await act('accountant', 'enter a UPI settlement', () =>
          enterUpiSettlement(date, String(c.upi), '', `UPI${date.replace(/-/g, '')}`),
        )) as any
      )?.ok;
  }
  // The owner's morning summary of yesterday, as the 11:05 job writes it.
  if (i > 0) {
    clock(today, '11:05');
    await stage('morning summary', () => runDailySummaries(DAYS[i - 1]!, [outlet]));
  }
}

async function ordering(i: number) {
  clock(today, '07:45');
  const sups = SUP_KEYS.filter((k) => k !== 'gas')
    .sort(() => rand() - 0.5)
    .slice(0, int(2, 3));
  const groups = sups.map((sup) => ({
    supplierId: S[sup],
    items: distinct(Array.from({ length: int(2, 3) }, () => lineFor(sup))).map(([item, qty]) => ({
      item,
      qty: String(qty),
    })),
  }));
  const placed: any = await act('chef', 'place orders', () =>
    placeOrders({ forDate: today, requestId: null, note: '', groups }),
  );
  const orders: { id: number; sup: SupKey; items: { item: string; qty: string }[] }[] = [];
  if (placed?.kind === 'sent')
    placed.orders.forEach((o: any, k: number) => orders.push({ id: o.id, sup: sups[k]!, items: groups[k]!.items }));
  clock(today, '08:15');
  const approved: typeof orders = [];
  for (const o of orders) {
    const roll = rand();
    if (roll < 0.07)
      await act('gm', 'reject an order', () =>
        decideOrder(o.id, { action: 'reject', items: null, standing: null, note: 'We still have stock' }),
      );
    else if (roll < 0.18) {
      await act('gm', 'send an order up to the owner', () =>
        decideOrder(o.id, {
          action: 'escalate',
          items: null,
          standing: null,
          note: 'Bigger than usual, the owner to decide',
        }),
      );
      clock(today, '08:40');
      if (
        (
          (await act('owner', 'approve an order sent up', () =>
            decideOrder(o.id, { action: 'approve', items: null, standing: null, note: '' }),
          )) as any
        )?.ok
      )
        approved.push(o);
      clock(today, '08:15');
    } else {
      const reduce = rand() < 0.2;
      const items = reduce
        ? o.items.map((it) => ({ ...it, qty: String(Math.max(1, Math.floor(Number(it.qty) * 0.7))) }))
        : null;
      if (
        (
          (await act('gm', reduce ? 'approve an order, trimmed' : 'approve an order', () =>
            decideOrder(o.id, { action: 'approve', items, standing: null, note: reduce ? 'Less is enough' : '' }),
          )) as any
        )?.ok
      )
        approved.push(items ? { ...o, items } : o);
    }
  }
  clock(today, '08:30');
  for (const o of approved)
    await act('gm', 'mark an order sent to the supplier', () => sentToSupplier(o.id, null, 'Called the supplier'));
  void i;
  return approved;
}

const latestCost = async () =>
  (
    await serviceSelect<{ id: number; status: string }>(
      `costs?select=id,status&outlet_id=eq.${outlet}&order=id.desc&limit=1`,
    )
  )[0];

async function requestsCostsSpends(i: number, live = false) {
  const dow = dowOf(today),
    dom = domOf(today);
  // Requests: food from the chef twice a week, something for the building from a receiver on Thursdays.
  clock(today, '10:00');
  const reqs = [
    ...(dow === 1 || dow === 5
      ? [
          {
            by: 'chef' as Role,
            kind: 'food',
            title: pick([
              'More basmati for the weekend',
              'Extra ghee for the biryani week',
              'Fresh herbs for the new menu',
              'Single-origin beans for the pour-over',
            ]),
            estimate: String(int(8, 26) * 250),
          },
        ]
      : []),
    ...(dow === 4
      ? [
          {
            by: 'receiver' as Role,
            kind: 'operational',
            title: pick([
              'Fix the walk-in freezer compressor',
              'New mop and bucket set',
              'Service the espresso machine',
              'Generator service',
              'Replace two dining chairs',
            ]),
            estimate: String(int(12, 120) * 250),
          },
        ]
      : []),
  ];
  for (const r of reqs) {
    const sent: any = await act(r.by, 'send a request', () =>
      sendRequest({
        kind: r.kind as any,
        title: r.title,
        details: '',
        estimate: r.estimate,
        neededBy: plusDays(today, 2),
      }),
    );
    if (!sent?.ok) continue;
    clock(today, '10:20');
    if (Number(r.estimate) >= MAJOR) {
      await act('gm', 'send a request up to the owner', () => decideRequest(sent.id, 'escalate', 'Big spend'));
      const yes = rand() < 0.75;
      await act('owner', yes ? 'approve a request' : 'reject a request', () =>
        decideRequest(sent.id, yes ? 'approve' : 'reject', yes ? '' : 'Not this month'),
      );
    } else await act('gm', 'approve a request', () => decideRequest(sent.id, 'approve', ''));
    // In the last two days an approved request is left open: it shows as approved and not done yet.
    if (i >= N - 3) continue;
    clock(today, '16:00');
    const st = await serviceSelect<{ status: string }>(`requests?select=status&id=eq.${sent.id}`);
    if (st[0]?.status === 'approved') {
      const fd = form(
        r.kind === 'food'
          ? { id: String(sent.id), spent: 'no', note: 'Came with the supplier order' }
          : {
              id: String(sent.id),
              spent: 'yes',
              actual: r.estimate,
              paidBy: 'accrued',
              head: '6300',
              note: 'Done, the bill is with the GM',
            },
      );
      const done: any = await act(r.by, 'mark a request done', () => markRequestDone(fd));
      if (done?.ok && done.status === 'proposed') {
        const [c] = await serviceSelect<{ id: number }>(`costs?select=id&request_id=eq.${sent.id}`);
        if (c) await act('owner', 'approve what a request cost', () => judgeCost(c.id, true, '', null));
      }
    }
    clock(today, '10:00');
  }

  // Running costs: the GM records each, the owner decides.
  clock(today, '15:00');
  const costs: [string, string, string, 'bank' | 'cash'][] = [
    ...(dom === 1 ? [['Rent for the month', '120000', '6400', 'bank'] as [string, string, string, 'bank']] : []),
    ...(dom === 5 ? [['Electricity bill', '38500', '6100', 'bank'] as [string, string, string, 'bank']] : []),
    ...(dom === 15 ? [['Instagram and Zomato ads', '12000', '6500', 'bank'] as [string, string, string, 'bank']] : []),
    ...(dom === 28 ? [['Salaries and wages', '340000', '6200', 'bank'] as [string, string, string, 'bank']] : []),
    ...(dom === 20 ? [['New music system', '85000', '6800', 'bank'] as [string, string, string, 'bank']] : []),
    ...(dow === 3 ? [['Generator diesel', '3650', '6100', 'cash'] as [string, string, string, 'cash']] : []),
    ...(dow === 6 ? [['Cleaning supplies', '1250', '6800', 'cash'] as [string, string, string, 'cash']] : []),
  ];
  for (const [what, amount, head, how] of costs) {
    const paidBy = how === 'cash' && (await till()) > Number(amount) + 3_000 ? 'cash' : 'bank';
    const c: any = await act('gm', 'record a cost', () =>
      sendCost({
        line: `${what.toLowerCase()} ${amount} ${paidBy} ${today}`,
        what,
        amount,
        head,
        headSource: 'words',
        paidBy,
      } as any),
    );
    if (!c?.ok) continue;
    const row = await latestCost();
    if (!row || row.status !== 'proposed') continue;
    clock(today, '15:30');
    if (what === 'New music system')
      await act('owner', 'reject a cost', () => judgeCost(row.id, false, 'Not this quarter', null));
    else await act('owner', 'approve a cost', () => judgeCost(row.id, true, '', null));
    clock(today, '15:00');
  }

  // Money staff spent from their own pocket, handed in with the bill's photo.
  if (!live && (dow === 2 || dow === 5)) {
    clock(today, '12:10');
    const big = dom === 17;
    const by: Role = dow === 2 ? 'receiver' : 'chef';
    const [what, amount, head] = big
      ? ['Knife sharpening and two new boards', '6200', '6800']
      : pick([
          ['Taxi to the wholesale market', '450', '6600'],
          ['Tape, markers and labels', '320', '6800'],
          ['Ice from the corner shop', '280', '6800'],
          ['Auto to the bank', '160', '6600'],
          ['Light bulbs for the pass', '540', '6300'],
        ]);
    const s: any = await act(by, 'hand in money spent', () =>
      sendSpend(
        form({
          what: what!,
          amount: amount!,
          head: head!,
          paidBy: 'staff',
          spentOn: today,
          note: '',
          photo: photo('spend.png'),
        }),
      ),
    );
    const row = s?.ok ? await latestCost() : null;
    if (row) {
      clock(today, '12:40');
      if (big) {
        await act('gm', 'send a spend up to the owner', () => sendCostOn(row.id, 'Over my limit'));
        await act('owner', 'approve a spend', () => judgeCost(row.id, true, '', null));
        await act('owner', 'pay a spend back from the bank', () => payBack(row.id, 'bank'));
      } else if (dom === 10) {
        await act('gm', 'reject a spend', () =>
          judgeCost(row.id, false, 'No bill with it. Ask the shop for one next time.', null),
        );
      } else {
        const ok: any = await act('gm', 'approve a spend', () => judgeCost(row.id, true, '', null));
        // Paid back from the till the same day; in the last week it still waits to be paid back.
        if (ok?.ok && i < N - 6 && (await till()) > Number(amount) + 3_000)
          await act('gm', 'pay a spend back from the cash counter', () => payBack(row.id, 'cash'));
      }
    }
  }
}

async function receivingDay(
  i: number,
  approved: { id: number; sup: SupKey; items: { item: string; qty: string }[] }[],
) {
  const times = ['09:05', '09:50', '10:40', '11:30', '12:20', '13:05', '14:15', '15:25', '16:35', '17:10'];
  let made = 0;
  const at = () => times[Math.min(times.length - 1, made)]!;
  const who = () => pick(receivers());
  let skip: number | null = null;
  if (approved.length > 1 && rand() < 0.2) skip = approved[approved.length - 1]!.id;
  for (const o of approved) {
    if (o.id === skip) continue;
    clock(today, at());
    const special = rand();
    const drift: [number, number] = special < 0.07 ? [0.11, 0.14] : special < 0.1 ? [0.17, 0.22] : [-0.03, 0.05];
    const lines = o.items.map(
      ({ item, qty }) =>
        [
          item,
          rand() < 0.12 ? Math.max(1, Number(qty) - 1) : Number(qty),
          round(lastPrice.get(`${o.sup}|${item}`)! * (1 + drift[0] + rand() * (drift[1] - drift[0]))),
        ] as [string, number, number],
    );
    await receive({
      by: who(),
      sup: o.sup,
      lines,
      orderId: o.id,
      what: drift[0] > 0.1 ? 'a delivery, prices up' : 'a delivery against its order',
    });
    made++;
  }
  if (skip) {
    clock(today, '17:30');
    await act('gm', 'mark an order that didn’t come', () => didntCome(skip!, 'Supplier says tomorrow'));
  }

  // The odd case of the day, a different one each day of the week.
  clock(today, at());
  const odd = i % 6;
  const prev = usedInvoices.length ? pick(usedInvoices) : null;
  if (odd === 0 && prev) {
    const dup = await receive({
      by: 'receiver',
      sup: prev.sup,
      lines: [lineFor(prev.sup)],
      invoice: prev.invoice,
      what: 'the same invoice number again',
    });
    made++;
    if (dup.r?.kind === 'checked') {
      await receive({
        by: 'receiver',
        sup: prev.sup,
        lines: [lineFor(prev.sup)],
        invoice: prev.invoice,
        duplicateOverride: true,
        what: 'the same number, said to be a different bill',
      });
      made++;
    }
  }
  if (odd === 1) {
    await receive({
      by: who(),
      sup: 'meat',
      lines: [lineFor('meat')],
      photos: ['bill_photo'],
      what: 'no photo of the goods',
    });
    made++;
  }
  if (odd === 2) {
    await receive({
      by: 'receiver',
      sup: 'veg',
      lines: [lineFor('veg')],
      billDate: plusDays(today, -10),
      what: 'paper dated ten days ago',
    });
    made++;
  }
  if (odd === 3) {
    await receive({
      by: who(),
      sup: 'dry',
      lines: [[RICE, int(10, 14), round(lastPrice.get(`dry|${RICE}`)!)]],
      what: 'a big bill with no order',
    });
    made++;
  }
  if (odd === 4) {
    const lines = distinct([lineFor('drinks'), lineFor('drinks')]);
    await receive({
      by: 'receiver',
      sup: 'drinks',
      lines,
      typedTotal: totalOf(lines) + 500,
      what: 'the typed total differs from the lines',
    });
    made++;
  }

  // Everyday bills with no order, some paid from the till.
  const more = int(2, 4);
  for (let k = 0; k < more; k++) {
    clock(today, at());
    const sup = pick(SUP_KEYS.filter((x) => x !== 'dry'));
    const lines = distinct(
      Array.from({ length: sup === 'gas' ? 1 : int(1, 3) }, () =>
        lineFor(sup, [-0.03, 0.04], sup === 'drinks' ? [1, 5] : [1, 8]),
      ),
    );
    const cap = NO_ORDER_LIMIT * 0.7,
      total = totalOf(lines);
    if (total > cap) for (const l of lines) l[1] = Math.max(1, Math.floor((l[1] * cap) / total));
    await receive({
      by: who(),
      sup,
      lines,
      mode: await cashIfAffordable(totalOf(lines), rand() < 0.3),
      what: 'an everyday bill',
    });
    made++;
  }
}

async function payments(i: number) {
  if (i >= N - 3) return; // the last days' bills stay open: due today, due tomorrow, a few overdue
  clock(today, '16:30');
  await as(P.owner!, { outlet });
  const due = (await dues(P.owner!.id, outlet)).filter((x) => x.outstanding > 0 && x.due_date && x.due_date <= today);
  const bySup = new Map<string, typeof due>();
  for (const x of due) bySup.set(x.supplier_id, [...(bySup.get(x.supplier_id) ?? []), x]);
  let ref = 0;
  for (const [sup, rows] of bySup) {
    const partial = rand() < 0.12;
    const allocations = rows.map((r, k) => ({
      documentId: r.document_id,
      amount: typed(partial && k === 0 ? Math.floor(r.outstanding / 2) : r.outstanding),
    }));
    const total = allocations.reduce((t, a) => t + Number(a.amount), 0);
    const method = total < 2000 && rand() < 0.5 && (await till()) > total + 3_000 ? 'cash' : 'bank';
    const fd = form({
      key: randomUUID(),
      supplierId: sup,
      method,
      reference: method === 'bank' ? `NEFT/${today.replace(/-/g, '')}-${++ref}` : 'Cash to the driver',
      allocations: JSON.stringify(allocations),
      ...(method === 'bank' ? { proof: photo('transfer.png') } : {}),
    });
    await act('owner', partial ? 'pay a supplier in part' : 'pay a supplier', () => paySupplier(fd));
  }
  if (i === 8)
    await act('owner', 'pay a supplier an advance', () =>
      payAnAdvance(
        form({
          key: randomUUID(),
          supplierId: S.fish,
          method: 'bank',
          reference: 'ADV/FESTIVE-01',
          amount: '15,000',
          confirmed: 'yes',
          proof: photo('advance.png'),
        }),
      ),
    );
  if (i === 15) {
    const open = (await dues(P.owner!.id, outlet)).find((x) => x.outstanding > 0 && x.due_date && x.due_date > today);
    if (open)
      await act('owner', 'move a bill’s due date', () =>
        changeDueDate(
          open.document_id,
          plusDays(open.due_date!, 3),
          `${open.supplierName} agreed to wait till the weekend`,
        ),
      );
  }
}

const PLATFORM = { swiggy: { bp: 2200, label: 'SWG' }, zomato: { bp: 2500, label: 'ZMT' } } as const;
/** A platform's weekly payout for every closed day it hasn't paid yet, up to last Sunday: one line a day, its deductions worked out. */
async function payout(platform: 'swiggy' | 'zomato', through: string, overcharge = false) {
  const days = DAYS.filter(
    (d) => d <= through && CLOSES[d]?.closed && CLOSES[d]![platform] > 0 && !CLOSES[d]![`${platform}Paid`],
  );
  if (!days.length) return;
  const rate = (PLATFORM[platform].bp + (overcharge ? 300 : 0)) / 10_000;
  const lines = days.map((d) => {
    const value = CLOSES[d]![platform] * 100;
    return {
      ref: `${PLATFORM[platform].label}-${d}`,
      date: d,
      value,
      commission: Math.round(value * rate),
      net: null as number | null,
    };
  });
  const orders = lines.reduce((t, l) => t + l.value, 0),
    commission = lines.reduce((t, l) => t + l.commission, 0);
  const commissionGst = Math.round(commission * 0.18),
    tds = Math.round(orders * 0.01),
    tcs = Math.round(orders * 0.005),
    gstPaid = Math.round((orders * 5) / 105);
  const net = orders - commission - commissionGst - tds - tcs - gstPaid;
  const p = {
    utr: `${PLATFORM[platform].label}${today.replace(/-/g, '')}`,
    paidOn: today,
    periodFrom: days[0]!,
    periodTo: days.at(-1)!,
    orders,
    commission,
    commissionGst,
    tds,
    tcs,
    gstPaid,
    adjustments: 0,
    net,
    lines,
  };
  const r: any = await act('accountant', `record a ${platform === 'swiggy' ? 'Swiggy' : 'Zomato'} payout`, () =>
    recordPlatformPayout(platform, p as any),
  );
  if (r?.ok) for (const d of days) CLOSES[d]![`${platform}Paid`] = true;
}

async function books(i: number) {
  const dow = dowOf(today);
  // Wednesdays: the platforms pay for the week up to Sunday. Zomato falls behind in the last fortnight.
  if (dow === 3 && i >= 3) {
    clock(today, '12:00');
    const sunday = plusDays(today, -3);
    await payout('swiggy', sunday, domOf(today) > 14 && domOf(today) <= 21);
    if (i < N - 14) await payout('zomato', sunday);
  }
  // Sundays: the accountant's reconciliation.
  if (dow === 7) {
    clock(today, '14:00');
    await as(P.accountant!, { outlet });
    const tb = await trialBalance({ personId: P.accountant!.id }, outlet);
    const bank = tb.find((r) => r.account_code === '1020');
    const bookBank = bank ? bank.debit_kobo - bank.credit_kobo : 0;
    await act('accountant', 'enter the bank balance', () =>
      saveBankBalance(today, typed(bookBank), 'From net banking'),
    );
    const view: any = await bankView(P.accountant!.id, outlet);
    const pays: any[] = view.uncleared.slice(0, 40);
    const incoming = await unmatchedMoneyIn(P.accountant!.id, outlet);
    // The last Sunday's statement stops two days short: a few lines stay to be matched.
    const keepBack = i >= N - 7 ? 3 : 0;
    const out = pays.slice(0, Math.max(0, pays.length - keepBack)),
      inn = incoming.slice(0, Math.max(0, incoming.length - keepBack));
    const csv = [
      'Date,Description,Amount,Reference',
      ...out.map((p) => `${dmy(p.business_date)},NEFT to supplier,"-${printed(p.amount_kobo)}",OUT-${p.id}`),
      ...inn.map(
        (c: any) =>
          `${dmy(today)},${c.kind === 'payout' ? 'PLATFORM PAYOUT' : 'MERCHANT SETTLEMENT'},"${printed(c.net)}",IN-${c.kind}-${c.id}`,
      ),
      `${dmy(today)},Account maintenance charges,"-295.00",CHG-${today}`,
    ].join('\n');
    await act('accountant', 'paste the bank statement', () => pasteStatement(csv));
    const v2: any = await bankView(P.accountant!.id, outlet);
    for (const p of out) {
      const line = v2.lines.find((l: any) => l.reference === `OUT-${p.id}`);
      if (line) await act('accountant', 'match a payment to the statement', () => matchStatementLine(line.id, p.id));
    }
    for (const c of inn as any[]) {
      const line = v2.lines.find((l: any) => l.reference === `IN-${c.kind}-${c.id}`);
      if (line) await act('accountant', 'match money in to the statement', () => matchIncoming(line.id, c.kind, c.id));
    }
    const chg = v2.lines.find((l: any) => l.reference === `CHG-${today}`);
    if (chg && i < N - 7)
      await act('accountant', 'explain a statement line', () =>
        explainStatementLine(chg.id, 'Monthly account charges, posted with the bank charges adjustment'),
      );
    // Supplier statements: three agree with the books; one a fortnight is ₹500 out and gets explained (the newest stays open).
    const bal = psql(
      `select s.id || ' ' || sum(l.credit_kobo - l.debit_kobo) from public.suppliers s join public.journal_lines l on l.supplier_id = s.id and l.account_code = '2000' where s.outlet_id = ${q(outlet)} group by s.id, s.name having sum(l.credit_kobo - l.debit_kobo) > 0 order by s.name limit 3`,
    )
      .split('\n')
      .filter(Boolean)
      .map((l) => ({ supplier_id: l.split(' ')[0]!, owed_kobo: Number(l.split(' ')[1]) }));
    for (const [k, b] of bal.entries()) {
      const diff = k === 0 && Math.floor(i / 7) % 2 === 1 ? 50_000 : 0;
      await act('accountant', 'enter a supplier’s statement', () =>
        saveSupplierStatement(
          b.supplier_id,
          today,
          typed(Math.max(0, b.owed_kobo + diff)),
          'Statement from the supplier',
        ),
      );
    }
    if (i < N - 7) {
      const open = await serviceSelect<{ id: number }>(
        `reconciliation_items?select=id&outlet_id=eq.${outlet}&status=eq.open`,
      );
      for (const x of open)
        await act('accountant', 'explain a difference', () =>
          explainDifference(x.id, 'Their statement includes a crate deposit we return next week'),
        );
    }
  }
  // A correction mid-month: the accountant proposes, the owner approves. Another in the last days still waits.
  if (i === 14 || i === N - 2) {
    clock(today, '15:10');
    const lines =
      i === 14
        ? [
            { account: '6700', supplierId: '', debit: '590', credit: '' },
            { account: '1020', supplierId: '', debit: '', credit: '590' },
          ]
        : [
            { account: '6800', supplierId: '', debit: '500', credit: '' },
            { account: '1000', supplierId: '', debit: '', credit: '500' },
          ];
    await act('accountant', 'propose an adjustment', () =>
      propose(
        i === 14
          ? 'Bank account charges for two fortnights, from the statement'
          : 'Cleaning bought from the cash counter on Saturday, missed at the close',
        lines as any,
      ),
    );
    if (i === 14) {
      const [adj] = await serviceSelect<{ id: number }>(
        `adjustment_requests?select=id&outlet_id=eq.${outlet}&order=id.desc&limit=1`,
      );
      if (adj) await act('owner', 'approve an adjustment', () => decide(adj.id, true, ''));
    }
  }
}

async function admin(i: number) {
  if (i === 0) {
    clock(today, '09:00');
    await act('owner', 'set a platform’s commission', () =>
      savePlatformTerms('swiggy', '22', plusDays(MONTH, -30), 'Contract, renewed in April'),
    );
    await act('owner', 'set a platform’s commission', () =>
      savePlatformTerms('zomato', '25', plusDays(MONTH, -30), 'Contract'),
    );
  }
  if (i === 5 || i === 18) {
    clock(today, '11:00');
    const s =
      i === 5
        ? { name: 'Koliwada Ice', phone: '+919820000099', contact: 'Iqbal', supplies: 'Ice', terms: '0' }
        : {
            name: 'Quick Tissue Co',
            phone: '+919820000077',
            contact: 'Deepa',
            supplies: 'Tissues and napkins',
            terms: '7',
          };
    await act('gm', 'propose a supplier', () => proposeSupplier(s as any));
    const [row] = await serviceSelect<{ id: string }>(
      `suppliers?select=id&outlet_id=eq.${outlet}&name=eq.${encodeURIComponent(s.name)}`,
    );
    if (row)
      await act('owner', i === 5 ? 'approve a supplier' : 'reject a supplier', () =>
        judgeSupplier(row.id, i === 5, i === 5 ? '' : 'City Beverages already brings these'),
      );
  }
  if (!HOSTED && (i === 9 || i === 16)) {
    clock(today, '11:30');
    await hire(i === 9 ? 'receiver2' : 'temp', i === 9 ? 'Meera Joshi' : 'Imran Shaikh', 'staff', ['receiving']);
  }
  if (i === 24 && P.temp) {
    clock(today, '18:00');
    await act('owner', 'switch a person off', () =>
      endAccess(P.temp!.id, 'Covered the festive rush; the cover is over'),
    );
  }
  if (i === 11) {
    clock(today, '12:00');
    await act('owner', 'propose new limits', () =>
      proposeLimits('policy-2.0', plusDays(today, 1), { noOrderLimit: '30,000' }, 'Bulk rice and oil buys are routine'),
    );
    await act('accountant', 'sign new limits', () => signLimits('policy-2.0'));
  }
  if (i === N - 2) {
    clock(today, '12:00');
    await act('owner', 'propose new limits', () =>
      proposeLimits('policy-2.1', plusDays(today, 3), { noOrderLimit: '35,000' }, 'Festive season stocking'),
    );
  }
}

async function closeDay(date: string, at: { date: string; hm: string }) {
  clock(at.date, at.hm);
  // The day's sales in rupees, busier towards the weekend. Menu prices carry 5% GST (CGST and SGST, half each),
  // worked out after any discount. Guests pay by card, UPI or cash; Swiggy and Zomato owe for their orders.
  const dow = dowOf(date);
  const gross = round([0, 72, 76, 82, 88, 124, 146, 118][dow]! * 1_000 * (0.9 + rand() * 0.2), 100);
  const discounts = round(gross * 0.02, 50);
  const net = gross - discounts;
  const gst = Math.round((net * 100 * 5) / 105);
  const sgst = Math.floor(gst / 2),
    cgst = gst - sgst;
  const swiggy = round(net * (0.11 + rand() * 0.05), 50),
    zomato = round(net * (0.07 + rand() * 0.05), 50);
  const house = net - swiggy - zomato;
  const card = round(house * (0.26 + rand() * 0.08), 50),
    upi = round(house * 0.46, 50);
  const cash = house - card - upi;
  const takeaway = round(house * 0.08, 50),
    dine = house - takeaway;
  const voids = Array.from({ length: int(0, 2) }, () => ({
    item: pick(['Butter chicken', 'Paneer tikka', 'Cold brew', 'Masala chaas', 'Avocado toast']),
    amount: int(3, 9) * 50,
  }));
  const covers = Math.round(gross / int(640, 760)),
    bills = Math.round(covers / 2.3);
  const raw = [
    OUTLET_NAME.toUpperCase(),
    `Day end report, business date ${dmy(date)}`,
    '----------------------------------------',
    `Gross sales                  ${printed(gross * 100)}`,
    `Discounts                    ${printed(discounts * 100)}`,
    `Net sales                    ${printed(net * 100)}`,
    `CGST @ 2.5%                  ${printed(cgst)}`,
    `SGST @ 2.5%                  ${printed(sgst)}`,
    `Covers                       ${covers}`,
    `Bills                        ${bills}`,
    `Card                         ${printed(card * 100)}`,
    `UPI                          ${printed(upi * 100)}`,
    `Cash                         ${printed(cash * 100)}`,
    `Swiggy                       ${printed(swiggy * 100)}`,
    `Zomato                       ${printed(zomato * 100)}`,
    ...voids.map((v) => `Void: ${v.item.padEnd(22)} ${printed(v.amount * 100)}`),
    '----------------------------------------',
  ].join('\n');
  // Pasted when the app's parser reads it back exactly; typed otherwise, as a GM would after a misread.
  const read = parsePosText(raw);
  const f = read.fields as unknown as Record<string, unknown>;
  const reads =
    f.gross === gross * 100 &&
    f.card === card * 100 &&
    f.cash === cash * 100 &&
    f.upi === upi * 100 &&
    f.swiggy === swiggy * 100 &&
    f.zomato === zomato * 100 &&
    f.cgst === cgst &&
    f.sgst === sgst;
  const input = {
    source: reads ? 'paste' : 'typed',
    raw: reads ? raw : '',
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
    swiggy: grouped(swiggy * 100),
    zomato: grouped(zomato * 100),
    district: '',
    channels: {
      dine_in: { sales: grouped(dine * 100), orders: String(Math.round(bills * 0.6)) },
      takeaway: { sales: grouped(takeaway * 100), orders: String(Math.round(bills * 0.08)) },
      swiggy: { sales: grouped(swiggy * 100), orders: String(Math.round(bills * 0.19)) },
      zomato: {
        sales: grouped(zomato * 100),
        orders: String(bills - Math.round(bills * 0.6) - Math.round(bills * 0.08) - Math.round(bills * 0.19)),
      },
    },
    voids: voids.map((v) => ({ item: v.item, amount: grouped(v.amount * 100) })),
    ...(reads ? { reportDate: read.reportDate, dateRange: read.dateRange, parser: read.parser } : {}),
  };
  CLOSES[date] = { net, card, upi, cash, swiggy, zomato, closed: false };
  await act('gm', 'enter the sales report', () => saveSalesReport(form({ input: JSON.stringify(input), date })));
  await as(P.gm!, { outlet });
  const state: any = await closeState(P.gm!.id, outlet, date);
  for (const v of (state.voids ?? []).filter((x: any) => x.kind === 'report' && x.status === 'unexplained'))
    await act('gm', 'give a void’s reason', () =>
      giveVoidReason(v.ref, pick(['Guest sent it back, cold', 'Wrong order keyed', 'Kitchen ran out'])),
    );
  await act('gm', 'enter the card slip', () => saveSlip(date, String(card)));
  const expected = await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: date });
  const bankIt = Math.max(
    0,
    Math.min(Math.floor((cash * 0.7) / 100) * 100, Math.floor((expected / 100 - 8_000) / 100) * 100),
  );
  if (bankIt > 0)
    await act('gm', 'record cash banked', () => saveBanking(date, String(bankIt), `DEP-${date.replace(/-/g, '')}`));
  const expected2 = await serviceRpc<number>('expected_cash', { p_outlet: outlet, p_date: date });
  const off = offFor(date);
  await act('gm', 'count the cash', () => saveCount(date, typed(expected2 + off * 100)));
  if (Math.abs(off) > CASH_TOLERANCE)
    await act('gm', 'explain a cash difference', () =>
      saveCashNote(date, off < 0 ? 'Change given wrongly at the bar' : 'Tip left in the cash counter'),
    );
  if (Math.abs(off) > CASH_GM_LIMIT) await act('owner', 'approve a cash difference', () => approveCashDifference(date));
  await resolveAllExceptions();
  const closed: any = await act('gm', 'close the day', () => closeTheDay(date));
  CLOSES[date]!.closed = !!closed?.ok;
  if (!closed?.ok) {
    await as(P.gm!, { outlet });
    const gates = ((await closeState(P.gm!.id, outlet, date)) as any).gates
      .filter((g: any) => !g.ok)
      .map((g: any) => g.key);
    FAILS.push(`${date}: the day did not close; open checks: ${gates.join(', ')}`);
  }
}

/** The first days of this month: last month counted, its GST typed, and signed by the accountant and the owner. */
async function monthEnd(i: number) {
  const dom = domOf(today);
  if (today.slice(0, 7) === MONTH.slice(0, 7)) return;
  if (dom === 1) {
    clock(today, '14:30');
    await act('accountant', 'count the stock', () =>
      saveStockCount(MONTH, true, '1,85,000', 'Stores, the walk-in and the bar'),
    );
    await act('accountant', 'name the Tally ledgers', () =>
      saveTallyLedgers('Daroma Hospitality Pvt Ltd', {
        5000: 'Purchase A/c',
        4000: 'Sales - Food and Beverage',
        1020: 'HDFC Bank Current A/c',
        1000: 'Cash-in-hand',
      } as any),
    );
  }
  if (dom === 2) {
    clock(today, '11:30');
    // The packaged drinks carry GST the outlet can claim: the accountant types it from three of last month's bills.
    await act('accountant', 'switch input credit on', () => saveInputCredit(true));
    const docs = await serviceSelect<{ id: number; amount_kobo: number }>(
      `documents?select=id,amount_kobo&outlet_id=eq.${outlet}&doc_type=eq.bill&status=eq.posted&supplier_id=eq.${S.drinks}&business_date=lte.${MONTH_END}&order=id&limit=3`,
    );
    for (const d of docs) {
      const half = Math.round((d.amount_kobo * 9) / 118);
      await act('accountant', 'type a bill’s GST', () =>
        saveBillGst({
          documentId: d.id,
          gstin: '27AABCC1234D1Z5',
          taxable: grouped(d.amount_kobo - 2 * half),
          cgst: grouped(half),
          sgst: grouped(half),
          igst: '',
        }),
      );
    }
  }
  if (dom === 3) {
    clock(today, '12:00');
    await act('accountant', 'sign the month', () => signTheMonth(MONTH));
  }
  if (dom === 4) {
    clock(today, '10:15');
    await act('owner', 'sign the month', () => signTheMonth(MONTH));
  }
  void i;
}

/** Today: something waits for each person, and the day is still open. */
async function liveDay() {
  clock(today, '07:45');
  const mk = (sup: SupKey) => ({
    supplierId: S[sup],
    items: distinct([lineFor(sup), lineFor(sup)]).map(([item, qty]) => ({ item, qty: String(qty) })),
  });
  const g1 = [mk('veg'), mk('dairy'), mk('dry')];
  const placed: any = await act('chef', 'place orders', () =>
    placeOrders({ forDate: today, requestId: null, note: '', groups: g1 }),
  );
  const ids: number[] = placed?.kind === 'sent' ? placed.orders.map((o: any) => o.id) : [];
  const tomorrow: any = await act('chef', 'place orders', () =>
    placeOrders({ forDate: plusDays(today, 1), requestId: null, note: 'For the weekend brunch', groups: [mk('meat')] }),
  );
  void tomorrow; // waits for the GM
  clock(today, '08:15');
  if (ids[0]) {
    await act('gm', 'approve an order', () =>
      decideOrder(ids[0]!, { action: 'approve', items: null, standing: null, note: '' }),
    );
    await act('gm', 'mark an order sent to the supplier', () => sentToSupplier(ids[0]!, null, 'Called the supplier'));
  }
  if (ids[1]) {
    await act('gm', 'approve an order', () =>
      decideOrder(ids[1]!, { action: 'approve', items: null, standing: null, note: '' }),
    );
    await act('gm', 'mark an order sent to the supplier', () => sentToSupplier(ids[1]!, null, 'WhatsApp to Lakshmi'));
  }
  if (ids[2])
    await act('gm', 'send an order up to the owner', () =>
      decideOrder(ids[2]!, {
        action: 'escalate',
        items: null,
        standing: null,
        note: 'Two months of rice in one go, the owner to decide',
      }),
    );

  clock(today, '10:00');
  await act('chef', 'send a request', () =>
    sendRequest({
      kind: 'food' as any,
      title: 'Truffle oil for the weekend specials',
      details: 'Two small bottles',
      estimate: '3200',
      neededBy: plusDays(today, 2),
    }),
  );
  const big: any = await act('receiver', 'send a request', () =>
    sendRequest({
      kind: 'operational' as any,
      title: 'Fix the walk-in freezer compressor',
      details: 'It trips every few hours',
      estimate: '18000',
      neededBy: plusDays(today, 1),
    }),
  );
  if (big?.ok)
    await act('gm', 'send a request up to the owner', () =>
      decideRequest(big.id, 'escalate', 'Urgent, and over my limit'),
    );

  clock(today, '11:00');
  const keep: number[] = [];
  if (ids[0])
    await receive({
      by: 'receiver',
      sup: 'veg',
      lines: g1[0]!.items.map(
        ({ item, qty }) => [item, Number(qty), lastPrice.get(`veg|${item}`)!] as [string, number, number],
      ),
      orderId: ids[0],
      what: 'a delivery against its order',
    });
  const up = await receive({
    by: 'receiver',
    sup: 'fish',
    lines: [['Pomfret (kg)', 8, round(lastPrice.get('fish|Pomfret (kg)')! * 1.12)]],
    what: 'prices up, left for the GM',
  });
  if (up.r?.kind === 'exception') keep.push(up.documentId);
  const rice = await receive({
    by: receivers().at(-1)!,
    sup: 'dry',
    lines: [[RICE, 14, lastPrice.get(`dry|${RICE}`)!]],
    what: 'a big bill with no order, left for the owner',
  });
  if (rice.r?.kind === 'exception') keep.push(rice.documentId);
  await receive({
    by: 'receiver',
    sup: 'gas',
    lines: [['LPG cylinder (19 kg)', 1, lastPrice.get('gas|LPG cylinder (19 kg)')!]],
    mode: await cashIfAffordable(1780, true),
    what: 'an everyday bill',
  });

  clock(today, '12:10');
  await act('receiver', 'hand in money spent', () =>
    sendSpend(
      form({
        what: 'Taxi to the wholesale market',
        amount: '450',
        head: '6600',
        paidBy: 'staff',
        spentOn: today,
        note: '',
        photo: photo('spend.png'),
      }),
    ),
  );
  const sp: any = await act('chef', 'hand in money spent', () =>
    sendSpend(
      form({
        what: 'Replacement blender jar',
        amount: '5400',
        head: '6300',
        paidBy: 'staff',
        spentOn: today,
        note: 'The old one cracked mid-service',
        photo: photo('spend.png'),
      }),
    ),
  );
  const row = sp?.ok ? await latestCost() : null;
  if (row) await act('gm', 'send a spend up to the owner', () => sendCostOn(row.id, 'Over my limit'));
  clock(today, '12:30');
  await act('gm', 'record a cost', () =>
    sendCost({
      line: `pest control quarterly 8500 bank ${today}`,
      what: 'Pest control, quarterly',
      amount: '8500',
      head: '6300',
      headSource: 'words',
      paidBy: 'bank',
    } as any),
  );
  clock(today, '13:00');
  await act('gm', 'propose a supplier', () =>
    proposeSupplier({
      name: 'Bandra Bakehouse',
      phone: '+919820000055',
      contact: 'Tanya',
      supplies: 'Sourdough and croissants',
      terms: '7',
    } as any),
  );
}

/* ------------------------------------------------------------------ the month */

describe(`A month at ${OUTLET_NAME}`, () => {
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
    // The app signs each person's five-minute token from the simulated clock, but the database checks it against the
    // real one: each is re-signed with real times on its way out. And nothing leaves this machine.
    const realSeconds = () => Math.floor((performance.timeOrigin + performance.now()) / 1000);
    const b64 = (b: Buffer) => b.toString('base64url');
    const previous = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const host = new URL(url).hostname;
      const ours = host === new URL(process.env.SUPABASE_URL!).hostname;
      if (!ours && host !== '127.0.0.1' && host !== 'localhost' && host !== 'api.anthropic.com')
        return Response.json({});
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
    delete process.env.ANTHROPIC_API_KEY;
    buildOutlet();
  });

  afterAll(() => {
    vi.useRealTimers();
    psql(
      `update kanjo_sim.clock set at = null; alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config'; drop schema if exists kanjo_sim cascade;`,
    );
  });

  it(`runs ${DAYS[0]} to ${END}`, async () => {
    await new Promise((r) => setTimeout(r, 1500)); // PostgREST picks up the simulated clock
    say(`Loading ${N} days into "${OUTLET_NAME}" (${outlet}) ...`);
    today = plusDays(MONTH, -1);
    clock(today, '10:00');
    for (const [key, name, role, duties] of HIRES)
      if (!(await hire(key, name, role, duties))) throw new Error(`Could not add ${name}: ${FAILS.at(-1)}`);
    if (HOSTED) {
      P.chef = P.receiver!;
      openingBalances();
    }
    for (const [i, date] of DAYS.entries()) {
      today = date;
      const last = i === N - 1;
      await stage('settlements', () => morning(i));
      const prev = i > 0 ? DAYS[i - 1]! : null;
      if (prev && LATE_CLOSE.has(domOf(prev)) && !CLOSES[prev]) {
        await stage('late close', () => closeDay(prev, { date, hm: '10:30' }));
        today = date;
      }
      if (prev && UNLOCKED.has(domOf(prev)) && !CLOSES[prev]) {
        clock(date, '11:30');
        await act('gm', 'try to close a locked day', () => closeTheDay(prev), 'any');
        await act('owner', 'unlock a day', () => unlockTheDay(prev, 'The GM was off on the night, closing late'));
        await stage('unlocked close', () => closeDay(prev, { date, hm: '11:45' }));
      }
      if (last) {
        await stage('today', () => liveDay());
        break;
      }
      const approved = (await stage('ordering', () => ordering(i))) ?? [];
      await stage('admin', () => admin(i));
      await stage('requests, costs and spends', () => requestsCostsSpends(i));
      await stage('receiving', () => receivingDay(i, approved));
      clock(today, '13:30');
      await stage('stopped bills', () => resolveAllExceptions());
      await stage('payments', () => payments(i));
      await stage('books', () => books(i));
      await stage('month end', () => monthEnd(i));
      if (!LATE_CLOSE.has(domOf(date)) && !UNLOCKED.has(domOf(date)))
        await stage('close', () => closeDay(date, { date, hm: '23:15' }));
      say(
        `  ${date}  ${CLOSES[date]?.closed ? `closed, net ${rs(CLOSES[date]!.net)}` : 'open'}  (${FAILS.length} problems so far)`,
      );
    }

    // The books at the end: balanced and sealed.
    await as(P.accountant!, { outlet });
    const tb = await trialBalance({ personId: P.accountant!.id }, outlet);
    const dr = tb.reduce((t, r) => t + r.debit_kobo, 0),
      cr = tb.reduce((t, r) => t + r.credit_kobo, 0);
    const s = await seal({ personId: P.accountant!.id }, outlet);
    const signed = await serviceSelect<Record<string, unknown>>(`month_closes?select=*&outlet_id=eq.${outlet}`);
    say(`\nDONE: ${Object.values(DONE).reduce((t, n) => t + n, 0)} actions.`);
    for (const [k, n] of Object.entries(DONE).sort((a, b) => b[1] - a[1])) say(`  ${String(n).padStart(4)}  ${k}`);
    say(
      `Books: debits ${formatRupees(dr)} = credits ${formatRupees(cr)}; seal ${s.brokenAt === null ? 'intact' : `BROKEN at ${s.brokenAt}`}; month rows: ${JSON.stringify(signed)}`,
    );
    say(`${FAILS.length} problems:`);
    for (const f of FAILS) say(`  - ${f}`);
    if (HOSTED) givePins();
    expect(dr).toBe(cr);
    expect(s.brokenAt).toBeNull();
  });
});
