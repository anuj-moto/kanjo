import { splitCsv } from './export';
import { type Kobo, formatRupees, kobo, parseRupees } from './money';
import { type Platform, PLATFORM_NAMES, datesIn } from './pos';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A business day as people say it: "Mon 7 Dec". */
export function dayName(iso: string): string {
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(t.getTime())
    ? iso
    : `${WEEKDAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTH_NAMES[t.getUTCMonth()]}`;
}

/**
 * Money coming in: card and UPI settlements from the acquirer or payment gateway, and the delivery and dining
 * platforms' payouts. Their files are read here, by code, into batches the accountant checks before anything posts.
 * Column names differ by provider, so each column is found by what its heading says; a file whose headings aren't
 * recognised is refused, never guessed. Confirm each provider's export against a real file before relying on it.
 */

export type Cell = string | number | Date | boolean | null | undefined;
export type Table = Cell[][];

/** A CSV file as a table. */
export const csvTable = (text: string): Table =>
  text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => splitCsv(l));

const text = (c: Cell) =>
  (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c)).trim();

/** A money cell: a spreadsheet number is rupees; text may carry ₹, commas, a minus or brackets. Null if blank or unreadable. */
export function cellMoney(c: Cell): number | null {
  if (typeof c === 'number') return Number.isFinite(c) ? Math.round(c * 100) : null;
  const t = text(c)
    .replace(/^(?:₹|rs\.?|inr)\s*/i, '')
    .replace(/\s/g, '');
  if (!t || t === '-') return null;
  const negative = /^-|^\(.*\)$|-$/.test(t) || /dr$/i.test(t);
  try {
    const k = parseRupees(t.replace(/[-()]|dr|cr/gi, ''));
    return negative ? -k : k;
  } catch {
    return null;
  }
}

/** A date cell: a spreadsheet date, an Excel day number, or text in the Indian day-first order. */
export function cellDate(c: Cell): string | null {
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? null : c.toISOString().slice(0, 10);
  if (typeof c === 'number' && c > 30000 && c < 80000)
    return new Date(Date.UTC(1899, 11, 30) + Math.round(c) * 86_400_000).toISOString().slice(0, 10);
  return datesIn(text(c))[0] ?? null;
}

type Columns<K extends string> = readonly (readonly [K, RegExp])[];
/**
 * The heading row (among the first rows) and which column holds what: each heading takes the first key whose pattern
 * it matches, so the order of the patterns settles overlaps ("GST on MDR" is GST, not the fee). A key may take several
 * columns (CGST and SGST), which add up.
 */
function findHeadings<K extends string>(
  rows: Table,
  cols: Columns<K>,
  need: readonly K[],
): { at: number; map: Map<K, number[]> } | null {
  for (let at = 0; at < Math.min(rows.length, 20); at++) {
    const map = new Map<K, number[]>();
    rows[at]!.forEach((c, i) => {
      const h = text(c).toLowerCase().replace(/[_.]+/g, ' ').replace(/\s+/g, ' ');
      if (!h) return;
      const key = cols.find(([, re]) => re.test(h))?.[0];
      if (key) map.set(key, [...(map.get(key) ?? []), i]);
    });
    if (need.every((k) => map.has(k))) return { at, map };
  }
  return null;
}
const moneyAt = (row: Cell[], idx: number[] | undefined, abs = false) => {
  if (!idx) return null;
  let t: number | null = null;
  for (const i of idx) {
    const v = cellMoney(row[i]);
    if (v !== null) t = (t ?? 0) + (abs ? Math.abs(v) : v);
  }
  return t;
};
const firstText = (row: Cell[], idx: number[] | undefined) => (idx ? text(row[idx[0]!]) : '');
const firstDate = (row: Cell[], idx: number[] | undefined) => (idx ? cellDate(row[idx[0]!]) : null);

// ---------------------------------------------------------------- card and UPI settlements

export interface SettlementBatch {
  reference: string;
  channel: 'card' | 'upi' | null; // null: the file doesn't say; the accountant picks
  paidOn: string | null;
  gross: Kobo;
  fee: Kobo;
  feeGst: Kobo;
  net: Kobo;
  /** The sales days it clears and how much of each; empty when the file gives no transaction dates (allocate oldest first). */
  days: { date: string; amount: Kobo }[];
  rows: number;
  problems: string[];
}

type SKey = 'paidOn' | 'reference' | 'txnDate' | 'gst' | 'fee' | 'net' | 'gross' | 'method';
const SETTLEMENT_COLUMNS: Columns<SKey> = [
  ['paidOn', /\b(settle(d|ment)? (date|on)|credit(ed)? (date|on)|payout date|value date|payment date|transfer date)\b/],
  [
    'reference',
    /\b(utr|rrn batch|settlement (id|ref|reference|no|number)|batch (id|no|number)|payout (id|ref)|reference|ref no)\b/,
  ],
  [
    'txnDate',
    /\b(trans(action)? date|txn date|tran date|sale date|order date|date of (transaction|sale)|created (at|on|date)|^date$)\b/,
  ],
  ['gst', /\b(gst|igst|cgst|sgst|service tax|tax on)\b/],
  ['fee', /\b(mdr|fees?|commission|charges?)\b/],
  [
    'net',
    /\b(net( amount| settlement| payable)?|settle(d|ment) amount|payout amount|credited amount|amount credited|amount settled)\b/,
  ],
  ['gross', /\b(gross|transaction amount|txn amount|sale amount|order amount|amount)\b/],
  ['method', /\b(payment (mode|method|type)|method|mode|instrument|card type|pay mode)\b/],
];

/**
 * An acquirer's or gateway's settlement file, one row per transaction (or per day), grouped into settlements by their
 * reference (the UTR, or the settlement id). Each settlement's days are its rows' transaction dates. A row with a
 * reference but no amount is left in `unread`.
 */
export function readSettlementFile(rows: Table): { batches: SettlementBatch[]; unread: string[]; error?: string } {
  const h = findHeadings(rows, SETTLEMENT_COLUMNS, ['reference', 'gross']);
  if (!h)
    return {
      batches: [],
      unread: [],
      error: 'The file needs a settlement reference (UTR or settlement id) column and an amount column',
    };
  const m = h.map;
  const groups = new Map<string, { b: SettlementBatch; netGiven: boolean; days: Map<string, number> }>();
  const unread: string[] = [];
  for (const row of rows.slice(h.at + 1)) {
    if (row.every((c) => !text(c))) continue;
    const ref = firstText(row, m.get('reference'));
    const gross = moneyAt(row, m.get('gross'));
    if (/^(total|grand total|sub ?total)\b/i.test(text(row[0])) || (!ref && gross === null)) continue;
    if (!ref || gross === null) {
      unread.push(row.map(text).filter(Boolean).join(', '));
      continue;
    }
    const method = firstText(row, m.get('method')).toLowerCase();
    const channel: SettlementBatch['channel'] = !m.has('method')
      ? null
      : /\bupi|vpa|qr|bhim/.test(method)
        ? 'upi'
        : /card|visa|master|rupay|amex|debit|credit|dc|cc/.test(method)
          ? 'card'
          : null;
    const key = `${ref}|${channel ?? ''}`;
    const g = groups.get(key) ?? {
      b: {
        reference: ref,
        channel,
        paidOn: null,
        gross: kobo(0),
        fee: kobo(0),
        feeGst: kobo(0),
        net: kobo(0),
        days: [],
        rows: 0,
        problems: [],
      },
      netGiven: m.has('net'),
      days: new Map(),
    };
    const fee = Math.abs(moneyAt(row, m.get('fee')) ?? 0),
      gst = Math.abs(moneyAt(row, m.get('gst')) ?? 0);
    const net = moneyAt(row, m.get('net'));
    g.b.gross = kobo(g.b.gross + gross);
    g.b.fee = kobo(g.b.fee + fee);
    g.b.feeGst = kobo(g.b.feeGst + gst);
    g.b.net = kobo(g.b.net + (net ?? gross - fee - gst));
    g.b.paidOn ??= firstDate(row, m.get('paidOn'));
    const day = firstDate(row, m.get('txnDate'));
    if (day) g.days.set(day, (g.days.get(day) ?? 0) + gross);
    g.b.rows++;
    groups.set(key, g);
  }
  const batches = [...groups.values()].map(({ b, days }) => {
    if (b.gross <= 0) b.problems.push('It clears nothing: a refund or chargeback batch, entered as an adjustment');
    if (b.gross - b.fee - b.feeGst !== b.net)
      b.problems.push("The amount less the fees and their GST isn't what the file says was paid");
    if (days.size) {
      b.days = [...days]
        .sort(([a], [c]) => a.localeCompare(c))
        .map(([date, amount]) => ({ date, amount: kobo(amount) }));
      if (b.days.some((d) => d.amount <= 0))
        b.problems.push('A day nets to nothing or less (refunds): enter it by hand');
    }
    return b;
  });
  return { batches, unread };
}

/**
 * Settle an amount against the days still waiting, oldest first: what a settlement with no transaction dates clears.
 * Null if the days waiting hold less than the amount.
 */
export function allocateOldest(
  open: readonly { date: string; open: number }[],
  amount: number,
): { date: string; amount: Kobo }[] | null {
  const out: { date: string; amount: Kobo }[] = [];
  let left = amount;
  for (const d of [...open].sort((a, b) => a.date.localeCompare(b.date))) {
    if (left <= 0) break;
    if (d.open <= 0) continue;
    const take = Math.min(left, d.open);
    out.push({ date: d.date, amount: kobo(take) });
    left -= take;
  }
  return left > 0 ? null : out;
}

// ---------------------------------------------------------------- platform payouts

export interface PayoutOrder {
  ref: string;
  date: string | null;
  value: Kobo;
  commission: Kobo | null;
  net: Kobo | null;
}
export interface ReadPayout {
  utr: string | null;
  paidOn: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  orders: Kobo;
  commission: Kobo;
  commissionGst: Kobo;
  tds: Kobo;
  tcs: Kobo;
  gstPaid: Kobo;
  /** Everything else the platform kept (positive) or added (negative): the remainder once the named deductions are out. */
  adjustments: number;
  net: Kobo;
  lines: PayoutOrder[];
  problems: string[];
}

type PKey =
  | 'utr'
  | 'paidOn'
  | 'orderRef'
  | 'orderDate'
  | 'gstPaid'
  | 'commissionGst'
  | 'tds'
  | 'tcs'
  | 'commission'
  | 'net'
  | 'value'
  | 'other';
const PAYOUT_COLUMNS: Columns<PKey> = [
  ['utr', /\b(utr|bank ref(erence)?|transfer ref(erence)?|payout ref(erence)?|neft ref)\b/],
  ['paidOn', /\b(payout date|settlement date|paid on|transfer date|credit(ed)? date|payment date)\b/],
  ['orderRef', /\b(order (id|no|number|ref)|order#|order #)\b/],
  ['orderDate', /\b(order (date|time|placed)|date of order|order created)\b/],
  ['gstPaid', /(9 ?\(5\)|gst (paid|deducted|retained|collected|remitted) by|gst on (food|order|item)s?|customer gst)/],
  [
    'commissionGst',
    /\b(gst on (commission|fees?|service|platform)|commission gst|gst on (swiggy|zomato) (fees?|commission))\b/,
  ],
  ['tds', /\b(tds|194 ?-?o)\b/],
  ['tcs', /\b(tcs|52 ?\(?1\)?)\b/],
  ['commission', /\b(commission|platform fees?|service fees?)\b/],
  [
    'net',
    /\b(net (payable|payout|amount|receivable)|payout amount|final payable|amount paid|amount transferred|net)\b/,
  ],
  [
    'value',
    /\b(customer payable|order value|bill amount|order (total|amount)|total order value|gross( amount| sales)?)\b/,
  ],
  [
    'other',
    /\b(adjustments?|refunds?|penalt(y|ies)|cancellation|recover(y|ies)|ads?|promotions?|discount share|other (charges|deductions)|deductions?)\b/,
  ],
];

/**
 * A platform's payout annexure, one row per order, grouped into payouts by UTR (the whole file is one payout when it
 * has no UTR column). Commission, its GST, TDS, TCS and the GST the platform paid under section 9(5) are read from
 * their columns as deductions, whatever their sign; whatever else the platform kept is the remainder, so the payout
 * always adds up to what reached the bank.
 */
export function readPayoutFile(rows: Table): { payouts: ReadPayout[]; unread: string[]; error?: string } {
  const h = findHeadings(rows, PAYOUT_COLUMNS, ['orderRef', 'value']);
  if (!h) return { payouts: [], unread: [], error: 'The file needs an order id column and an order value column' };
  const m = h.map;
  const groups = new Map<string, ReadPayout & { netGiven: boolean; netSum: number }>();
  const unread: string[] = [];
  for (const row of rows.slice(h.at + 1)) {
    if (row.every((c) => !text(c))) continue;
    const ref = firstText(row, m.get('orderRef'));
    const value = moneyAt(row, m.get('value'));
    if (/^(total|grand total|sub ?total)\b/i.test(text(row[0]))) continue;
    if (!ref || value === null) {
      if (ref || value !== null) unread.push(row.map(text).filter(Boolean).join(', '));
      continue;
    }
    const utr = firstText(row, m.get('utr')) || null;
    const key = utr ?? '';
    const g = groups.get(key) ?? {
      utr,
      paidOn: null,
      periodFrom: null,
      periodTo: null,
      orders: kobo(0),
      commission: kobo(0),
      commissionGst: kobo(0),
      tds: kobo(0),
      tcs: kobo(0),
      gstPaid: kobo(0),
      adjustments: 0,
      net: kobo(0),
      lines: [],
      problems: [],
      netGiven: m.has('net'),
      netSum: 0,
    };
    const commission = moneyAt(row, m.get('commission'), true);
    const net = moneyAt(row, m.get('net'));
    const date = firstDate(row, m.get('orderDate'));
    g.orders = kobo(g.orders + value);
    g.commission = kobo(g.commission + (commission ?? 0));
    g.commissionGst = kobo(g.commissionGst + (moneyAt(row, m.get('commissionGst'), true) ?? 0));
    g.tds = kobo(g.tds + (moneyAt(row, m.get('tds'), true) ?? 0));
    g.tcs = kobo(g.tcs + (moneyAt(row, m.get('tcs'), true) ?? 0));
    g.gstPaid = kobo(g.gstPaid + (moneyAt(row, m.get('gstPaid'), true) ?? 0));
    g.netSum += net ?? 0;
    if (net === null && m.has('net')) g.netGiven = false;
    g.paidOn ??= firstDate(row, m.get('paidOn'));
    if (date) {
      if (!g.periodFrom || date < g.periodFrom) g.periodFrom = date;
      if (!g.periodTo || date > g.periodTo) g.periodTo = date;
    }
    g.lines.push({
      ref,
      date,
      value: kobo(value),
      commission: commission === null ? null : kobo(commission),
      net: net === null ? null : kobo(net),
    });
    groups.set(key, g);
  }
  const payouts = [...groups.values()].map(({ netGiven, netSum, ...p }) => {
    const named = p.commission + p.commissionGst + p.tds + p.tcs + p.gstPaid;
    if (netGiven) {
      p.net = kobo(netSum);
      p.adjustments = p.orders - named - netSum;
    } else {
      // No net column: what reached the bank is typed (or matched from the bank line) before it posts.
      p.net = kobo(Math.max(0, p.orders - named));
      p.problems.push('The file gives no net payout: type what reached the bank');
    }
    if (p.net < 0) p.problems.push('The deductions are more than the orders');
    const refs = p.lines.map((l) => l.ref);
    const twice = refs.filter((r, i) => refs.indexOf(r) !== i);
    if (twice.length) p.problems.push(`Listed twice in this payout: ${[...new Set(twice)].slice(0, 5).join(', ')}`);
    return p;
  });
  return { payouts, unread };
}

export interface PayoutFinding {
  kind: 'more_than_sold' | 'commission_drift' | 'already_paid' | 'no_terms' | 'no_sales';
  text: string;
  date?: string;
  ref?: string;
}
export interface PayoutDay {
  date: string;
  sold: Kobo;
  paidBefore: Kobo;
  inPayout: Kobo;
  left: number;
}

/**
 * A payout checked order by order against the day reports: for each order day, what the report says the platform's
 * guests bought, what earlier payouts already paid for it, and what this one pays. It flags days paid beyond what was
 * sold, orders paid before, and a commission more than one point away from the agreed rate (overall, and order by
 * order). `commissionBp` is the agreed rate in basis points (2250 is 22.5%); null when no terms are set.
 */
export function payoutChecks(i: {
  platform: Platform;
  payout: Pick<ReadPayout, 'orders' | 'commission' | 'lines'>;
  soldByDay: Readonly<Record<string, number>>;
  paidByDay: Readonly<Record<string, number>>;
  commissionBp: number | null;
  paidRefs: ReadonlySet<string>;
}): { days: PayoutDay[]; findings: PayoutFinding[]; commissionBp: number | null } {
  const findings: PayoutFinding[] = [];
  const inPayout = new Map<string, number>();
  for (const l of i.payout.lines) if (l.date) inPayout.set(l.date, (inPayout.get(l.date) ?? 0) + l.value);
  const days: PayoutDay[] = [...inPayout]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => {
      const sold = i.soldByDay[date] ?? 0,
        before = i.paidByDay[date] ?? 0;
      return { date, sold: kobo(sold), paidBefore: kobo(before), inPayout: kobo(amount), left: sold - before - amount };
    });
  for (const d of days) {
    if (d.sold === 0)
      findings.push({
        kind: 'no_sales',
        date: d.date,
        text: `No ${PLATFORM_NAMES[i.platform]} sales on the report for ${dayName(d.date)}, but the payout pays for orders that day`,
      });
    else if (d.left < 0)
      findings.push({
        kind: 'more_than_sold',
        date: d.date,
        text: `Paid ${formatRupees(kobo(-d.left))} more for ${dayName(d.date)} than the report shows sold`,
      });
  }
  for (const l of i.payout.lines)
    if (i.paidRefs.has(l.ref))
      findings.push({ kind: 'already_paid', ref: l.ref, text: `Order ${l.ref} was paid in an earlier payout` });
  const effective = i.payout.orders > 0 ? Math.round((i.payout.commission * 10000) / i.payout.orders) : null;
  if (i.commissionBp === null)
    findings.push({
      kind: 'no_terms',
      text: 'No commission rate is set for this platform: set it to check the commission',
    });
  else {
    if (effective !== null && Math.abs(effective - i.commissionBp) > 100) {
      findings.push({
        kind: 'commission_drift',
        text: `Commission came to ${effective / 100}% of the orders; the agreed rate is ${i.commissionBp / 100}%`,
      });
    }
    const drifted = i.payout.lines.filter(
      (l) =>
        l.commission !== null &&
        l.value > 0 &&
        Math.abs(Math.round((l.commission * 10000) / l.value) - i.commissionBp!) > 100,
    );
    for (const l of drifted.slice(0, 10)) {
      findings.push({
        kind: 'commission_drift',
        ref: l.ref,
        text: `Order ${l.ref}: commission ${Math.round((l.commission! * 10000) / l.value) / 100}% against ${i.commissionBp / 100}%`,
      });
    }
    if (drifted.length > 10)
      findings.push({ kind: 'commission_drift', text: `And ${drifted.length - 10} more orders off the agreed rate` });
  }
  return { days, findings, commissionBp: effective };
}

// ---------------------------------------------------------------- what is still to arrive

export const AGE_BUCKETS = ['Up to 7 days', '8 to 15 days', '16 to 30 days', 'Over 30 days'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
const ageOf = (date: string, today: string) =>
  Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
export const bucketOf = (days: number): AgeBucket =>
  days <= 7 ? AGE_BUCKETS[0] : days <= 15 ? AGE_BUCKETS[1] : days <= 30 ? AGE_BUCKETS[2] : AGE_BUCKETS[3];

/**
 * Money still to arrive, by age: each day's sales not yet settled or paid out, counted from the sales day. Money that
 * is late shows in the older buckets.
 */
export function ageing(
  open: readonly { date: string; open: number }[],
  today: string,
): { bucket: AgeBucket; amount: Kobo; days: number }[] {
  const out = new Map<AgeBucket, { amount: number; days: number }>(AGE_BUCKETS.map((b) => [b, { amount: 0, days: 0 }]));
  for (const d of open) {
    if (d.open <= 0) continue;
    const b = out.get(bucketOf(ageOf(d.date, today)))!;
    b.amount += d.open;
    b.days += 1;
  }
  return AGE_BUCKETS.map((bucket) => ({ bucket, amount: kobo(out.get(bucket)!.amount), days: out.get(bucket)!.days }));
}

/** Whole days between a sales day and today. */
export const daysSince = ageOf;
