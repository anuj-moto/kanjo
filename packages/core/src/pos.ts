import { type Kobo, formatRupees, kobo, parseRupees, sum } from './money';
import { DEFAULT_POLICY, type Policy } from './policy';
import { billsTotal, splitGst } from './sales';

/**
 * The POS day-end report, read by code (never by Claude: these are the day's sales). The parser reads any "label
 * figure" layout: it matches each line's label to a field and takes the figure at the end. A POS whose report it knows
 * (a profile: Petpooja first) adds its own labels; a heading line ("Payments", "Order type") says whether the lines under
 * it are payments or channels. Whatever it can't place is shown to the GM, who checks every field before it is saved.
 */
export const POS_PARSER_VERSION = 'pos-generic@5';

/** The platforms that take orders for the restaurant and pay it later, less their commission. */
export type Platform = 'swiggy' | 'zomato' | 'district';
export const PLATFORMS: readonly Platform[] = ['swiggy', 'zomato', 'district'];
export const PLATFORM_NAMES: Record<Platform, string> = { swiggy: 'Swiggy', zomato: 'Zomato', district: 'District' };

/** Where a day's sales came from: the dining room, takeaway, the restaurant's own delivery, or a platform. */
export type Channel = 'dine_in' | 'takeaway' | 'delivery' | Platform;
export const CHANNELS: readonly Channel[] = ['dine_in', 'takeaway', 'delivery', 'swiggy', 'zomato', 'district'];
export const CHANNEL_NAMES: Record<Channel, string> = {
  dine_in: 'Dine-in',
  takeaway: 'Takeaway',
  delivery: 'Own delivery',
  swiggy: 'Swiggy',
  zomato: 'Zomato',
  district: 'District',
};
/** Each channel's bills total (gross less discounts, taxes in) and, when the report gives it, its orders. */
export type Channels = Partial<Record<Channel, { sales: Kobo; orders: number | null }>>;

/**
 * A day's report. `taxesAndService` is the taxes inside gross: since the tax split (Phase 1) taxes only, CGST + SGST +
 * VAT, with the service charge in `service`; on a report saved before it, GST and any service charge together, with no
 * split (cgst, sgst, vat and upi null). `transfer` is every payment that isn't card, cash, guest credit or a platform;
 * `upi` is the part of it paid by UPI (the rest is bank transfers). `swiggy`, `zomato` and `district` are what each
 * platform collected from its guests and owes the restaurant for the day (absent: none).
 */
export interface PosFields {
  gross: Kobo | null;
  discounts: Kobo | null;
  taxesAndService: Kobo | null;
  covers: number | null;
  bills: number | null;
  card: Kobo | null;
  cash: Kobo | null;
  transfer: Kobo | null;
  guestCredit: Kobo | null;
  cgst: Kobo | null;
  sgst: Kobo | null;
  vat: Kobo | null;
  service: Kobo | null;
  upi: Kobo | null;
  swiggy?: Kobo | null;
  zomato?: Kobo | null;
  district?: Kobo | null;
}
export interface PosVoid {
  item: string;
  amount: Kobo;
}
export interface ParsedPos {
  fields: PosFields;
  voids: PosVoid[];
  matched: string[];
  unplaced: string[];
  /** The POS the report came from, when the parser knows it ('generic' otherwise), and the parser that read it. */
  profile: string;
  parser: string;
  /** The business day the report says it is for (YYYY-MM-DD); null if it prints none. */
  reportDate: string | null;
  /** The report covers more than one day (a range): it can't close one day. */
  dateRange: { from: string; to: string } | null;
  /** The sales by channel, when the report prints them; null otherwise. */
  channels: Channels | null;
}

type Key = Exclude<keyof PosFields, Platform> | 'gst' | Platform;
const ADDS: ReadonlySet<Key> = new Set<Key>([
  'cgst',
  'sgst',
  'vat',
  'gst',
  'service',
  'card',
  'transfer',
  'upi',
  'swiggy',
  'zomato',
  'district',
]);
const COUNTS: ReadonlySet<Key> = new Set<Key>(['covers', 'bills']);
// Never placed: IGST (a restaurant's sales are within its state, so an IGST line is a mistake to check) and a bare
// "Tax" or "Taxes" line (it may hold liquor VAT as well as GST). The GM types what they are.
const NEVER = /\b(igst|tax|taxes|total tax)\b/i;
// First match wins, so "credit card" is card before "credit" is guest credit, UPI apps before bank transfers, the
// platforms before anything else, and "net sales" is never gross.
const LABELS: [Key, RegExp][] = [
  ['swiggy', /\bswiggy\b/i],
  ['zomato', /\bzomato\b/i],
  ['district', /\bdistrict\b/i],
  ['card', /\b(card|cards|pos terminal|rupay|visa|master ?card|debit)\b/i],
  ['upi', /\b(upi|gpay|google pay|phonepe|phone pe|paytm|bhim|qr)\b/i],
  ['transfer', /\b(transfer|transfers|bank trf|trf|bank|neft|imps|rtgs)\b/i],
  ['guestCredit', /\b(guest credit|on account|account|room charge|credit sales?|house account)\b/i],
  ['cash', /\bcash\b/i],
  ['discounts', /\bdiscounts?\b/i],
  ['cgst', /\bcgst\b/i],
  ['sgst', /\b(sgst|utgst)\b/i],
  ['gst', /\bgst\b/i],
  ['vat', /\bvat\b/i], // a bar's alcohol carries state VAT, outside GST
  ['service', /\b(service charge|service chg|svc|s\/c)\b/i],
  ['covers', /\b(covers|guests|pax)\b/i],
  ['bills', /\b(bills|checks|cheques|receipts|transactions|tickets)\b/i],
  ['gross', /\b(gross( sales)?|total sales|sales total)\b/i],
];
// The channels a line may name. Takeaway, dine-in and the restaurant's own delivery are channels wherever they appear;
// a platform's line is a channel under a channel heading, and otherwise what the platform owes (a payment).
const CHANNEL_LABELS: [Channel, RegExp][] = [
  ['swiggy', /\bswiggy\b/i],
  ['zomato', /\bzomato\b/i],
  ['district', /\bdistrict\b/i],
  ['dine_in', /\b(dine[ -]?in|dining)\b/i],
  ['takeaway', /\b(take[ -]?away|take[ -]?out|pick[ -]?up|parcel)\b/i],
  ['delivery', /\b(home delivery|own delivery|delivery)\b/i],
];
const CHANNEL_ONLY: ReadonlySet<Channel> = new Set<Channel>(['dine_in', 'takeaway', 'delivery']);
const CHANNEL_HEADING =
  /\b(order types?|order sources?|channels?|sales by (order )?(type|source|channel)|source wise|type wise)\b/i;
const PAYMENT_HEADING = /\b(payments?|settlements?|tenders?|mode of payment|payment (mode|type)s?)\b/i;
const SKIP = /\b(net|average|avg|per cover|per bill|total payments?|grand total|opening|closing|float)\b/i;
// The figure may carry ₹, Rs, Rs. or INR, is the last thing on the line and stands alone: "3.912.000" is unclear, never ₹0 or ₹3.91.
const FIGURE = /(?:^|\s)(-?(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?)\s*$/i;

/**
 * What the parser knows of a particular POS's report: how to recognise it, and labels it prints that the generic
 * reading wouldn't place (checked before the generic ones). Confirm each against a real export before relying on it.
 */
export interface PosProfile {
  id: string;
  name: string;
  version: string;
  detect: RegExp;
  labels: [Key, RegExp][];
}
export const POS_PROFILES: readonly PosProfile[] = [
  {
    // Petpooja's day-end sales summary (CSV or Excel export, or the printed summary).
    id: 'petpooja',
    name: 'Petpooja',
    version: 'petpooja@1',
    detect: /\bpet ?pooja\b/i,
    labels: [
      ['guestCredit', /\bdue payment\b/i],
      ['bills', /\b(no\.? of bills|total bills|bill count)\b/i],
      ['covers', /\b(no\.? of pax|total pax)\b/i],
      ['discounts', /\b(total discount|discount amount)\b/i],
    ],
  },
];

const empty = (): PosFields => ({
  gross: null,
  discounts: null,
  taxesAndService: null,
  covers: null,
  bills: null,
  card: null,
  cash: null,
  transfer: null,
  guestCredit: null,
  cgst: null,
  sgst: null,
  vat: null,
  service: null,
  upi: null,
});

// ---------------------------------------------------------------- the report's own date
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d)
    return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
const DATE_TOKENS =
  /\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b|\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})[\s,-]+(\d{4})\b|\b([a-z]{3,9})[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
const monthOf = (word: string) => {
  const i = MONTHS.indexOf(word.slice(0, 3).toLowerCase());
  return i < 0 ? null : i + 1;
};
/** Every date a line prints, in the Indian day-first order (12/07/2026 is 12 July), as YYYY-MM-DD. */
export function datesIn(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(DATE_TOKENS)) {
    let d: string | null = null;
    if (m[1]) d = iso(+m[1], +m[2]!, +m[3]!);
    else if (m[4]) d = iso(+m[6]!, +m[5]!, +m[4]);
    else if (m[7]) {
      const mo = monthOf(m[8]!);
      d = mo ? iso(+m[9]!, mo, +m[7]) : null;
    } else if (m[10]) {
      const mo = monthOf(m[10]);
      d = mo ? iso(+m[12]!, mo, +m[11]!) : null;
    }
    if (d) out.push(d);
  }
  return out;
}
// When the report was printed or run is not the day it is for.
const PRINTED = /\b(print(ed)?|generated|run on|created|downloaded|exported)\b/i;

/** Read a POS day-end report. `profileId` forces a profile; otherwise it is recognised from the text. */
export function parsePosText(text: string, profileId?: string): ParsedPos {
  const profile = POS_PROFILES.find((p) => (profileId ? p.id === profileId : p.detect.test(text))) ?? null;
  const labels = profile ? [...profile.labels, ...LABELS] : LABELS;
  const fields = empty();
  const voids: PosVoid[] = [];
  const matched: string[] = [],
    unplaced: string[] = [];
  const channels: Channels = {};
  const dates = new Set<string>();
  let range: { from: string; to: string } | null = null;
  let gst: number | null = null;
  const gstLines: string[] = [];
  let section: 'channels' | 'payments' | null = null;
  const set = (key: keyof PosFields, n: number | null) => {
    (fields as unknown as Record<string, number | null>)[key] = n;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    // A date line: the day the report is for (a range can't close one day). Never read as figures.
    const found = PRINTED.test(line) ? [] : datesIn(line);
    if (found.length) {
      const [a, b] = [found[0]!, found[found.length - 1]!];
      if (a !== b) range = a < b ? { from: a, to: b } : { from: b, to: a };
      else dates.add(a);
      matched.push(line);
      continue;
    }
    if (PRINTED.test(line) && /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(line)) {
      unplaced.push(line);
      continue;
    }
    const fig = line.match(FIGURE);
    // A heading: the lines under it are channels, or payments, or neither.
    if (!fig) {
      if (!/\d/.test(line) || CHANNEL_HEADING.test(line) || PAYMENT_HEADING.test(line)) {
        section = CHANNEL_HEADING.test(line)
          ? 'channels'
          : PAYMENT_HEADING.test(line) && !/\btax/i.test(line)
            ? 'payments'
            : null;
        if (/\d/.test(line)) unplaced.push(line);
        continue;
      }
      unplaced.push(line);
      continue;
    }
    const label = line
      .slice(0, fig.index)
      .replace(/[:=\-–]+\s*$/, '')
      .trim();
    if (/^void(ed)?\b/i.test(label)) {
      try {
        voids.push({
          item: label.replace(/^void(ed)?\b[:\s-]*/i, '').trim() || 'Void',
          amount: parseRupees(fig[1]!.replace(/\s/g, '')),
        });
        matched.push(line);
      } catch {
        unplaced.push(line);
      }
      continue;
    }
    const value = fig[1]!.replace(/^(-?)(?:₹|rs\.?|inr)/i, '$1').replace(/\s/g, '');
    // A channel line: under a channel heading, or a channel that can't be a payment (dine-in, takeaway, own delivery).
    const channel = CHANNEL_LABELS.find(([, re]) => re.test(label))?.[0];
    if (
      channel &&
      !SKIP.test(label) &&
      !/\bcharges?\b/i.test(label) &&
      (section === 'channels' || CHANNEL_ONLY.has(channel))
    ) {
      // The orders, if printed, are the whole number just before the amount: "Dine In 45 52,300.00", "Swiggy (32) 18,400".
      const count = label.match(/[\s(](\d{1,5})\)?(?:\s*(?:orders?|bills?|nos?\.?))?$/i);
      try {
        const sales = parseRupees(value);
        if (channels[channel]) {
          unplaced.push(line);
          continue;
        }
        channels[channel] = { sales, orders: count ? Number(count[1]) : null };
        matched.push(line);
      } catch {
        unplaced.push(line);
      }
      continue;
    }
    if (section === 'channels' || SKIP.test(label)) {
      unplaced.push(line);
      continue;
    }
    const key = labels.find(([, re]) => re.test(label))?.[0];
    if (!key || (NEVER.test(label) && !['cgst', 'sgst', 'gst', 'vat', 'service'].includes(key))) {
      unplaced.push(line);
      continue;
    }
    if (/\bigst\b/i.test(label)) {
      unplaced.push(line);
      continue;
    }
    try {
      const n = COUNTS.has(key)
        ? /^\d[\d,]*$/.test(value)
          ? Number(value.replace(/,/g, ''))
          : NaN
        : parseRupees(value);
      if (Number.isNaN(n)) {
        unplaced.push(line);
        continue;
      }
      if (key === 'gst') {
        gst = (gst ?? 0) + n;
        gstLines.push(line);
        continue;
      }
      // Several tax, card, UPI, transfer or platform lines add up (several taxes, card networks, UPI apps). Any other
      // field takes its first line; a second line for it is left unplaced for the GM (a second cash line may be a refund).
      const now = fields[key] ?? null;
      if (now === null) set(key, n);
      else if (ADDS.has(key)) set(key, kobo(now + n));
      else {
        unplaced.push(line);
        continue;
      }
      // UPI is a transfer: it counts in the transfers too.
      if (key === 'upi') set('transfer', kobo((fields.transfer ?? 0) + n));
      matched.push(line);
    } catch {
      unplaced.push(line);
    }
  }
  // A combined GST line splits evenly into CGST and SGST, unless the report prints them apart (then it is their total).
  if (gst !== null) {
    if (fields.cgst === null && fields.sgst === null) {
      const s = splitGst(gst);
      set('cgst', s.cgst);
      set('sgst', s.sgst);
      matched.push(...gstLines);
    } else unplaced.push(...gstLines);
  }
  const anyTax = fields.cgst !== null || fields.sgst !== null || fields.vat !== null;
  if (anyTax) {
    fields.cgst ??= kobo(0);
    fields.sgst ??= kobo(0);
    fields.vat ??= kobo(0);
    set('taxesAndService', kobo(fields.cgst + fields.sgst + fields.vat));
  }
  if (fields.transfer !== null) fields.upi ??= kobo(0);
  // A platform's channel sales are what it owes, when the report prints no payment line for it.
  for (const p of PLATFORMS) if (channels[p] && fields[p] == null) set(p, channels[p]!.sales);
  // Two different single dates (say the day, and the day after for the bar's late close): not one day, a range.
  if (!range && dates.size > 1) {
    const all = [...dates].sort();
    range = { from: all[0]!, to: all[all.length - 1]! };
  }
  return {
    fields,
    voids,
    matched,
    unplaced,
    profile: profile?.id ?? 'generic',
    parser: profile ? `${POS_PARSER_VERSION}+${profile.version}` : POS_PARSER_VERSION,
    reportDate: range ? null : ([...dates][0] ?? null),
    dateRange: range,
    channels: Object.keys(channels).length ? channels : null,
  };
}

/** What the platforms owe for the day, together. */
export const platformTotal = (f: Partial<Pick<PosFields, Platform>>) =>
  kobo((f.swiggy ?? 0) + (f.zomato ?? 0) + (f.district ?? 0));

/**
 * What is wrong with a report's channels, if anything (the database checks the same at the close): they must add up to
 * the bills, each platform's channel must be what it owes, and the orders, when every channel gives them, must be the
 * bill count.
 */
export function channelProblems(
  r: Pick<PosFields, 'gross' | 'discounts' | 'bills' | Platform> & { channels?: Channels | null },
): string[] {
  const c = r.channels;
  if (!c || !Object.keys(c).length) return [];
  const bad: string[] = [];
  const rows = Object.values(c);
  const sales = rows.reduce((t, v) => t + v!.sales, 0);
  if (sales !== (r.gross ?? 0) - (r.discounts ?? 0))
    bad.push(`The channels add up to ${formatRupees(kobo(sales))}, the bills to ${formatRupees(billsTotal(r))}`);
  for (const p of PLATFORMS) {
    if ((c[p]?.sales ?? 0) !== (r[p] ?? 0))
      bad.push(
        `${PLATFORM_NAMES[p]}'s channel sales ${formatRupees(c[p]?.sales ?? kobo(0))} aren't what it owes, ${formatRupees(r[p] ?? kobo(0))}`,
      );
  }
  if (
    rows.every((v) => v!.orders !== null) &&
    r.bills !== null &&
    rows.reduce((t, v) => t + v!.orders!, 0) !== r.bills
  ) {
    bad.push(`The channels' orders add up to ${rows.reduce((t, v) => t + v!.orders!, 0)}, the bills to ${r.bills}`);
  }
  return bad;
}

/**
 * Days with no report: every day from `from` to `to` (inclusive) that isn't in `have`. A day the restaurant was shut
 * still needs a report of nothing (or the day marked closed), so a missing day is never silently skipped.
 */
export function missingDays(from: string, to: string, have: Iterable<string>): string[] {
  const got = new Set(have);
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (!got.has(d)) out.push(d);
  }
  return out;
}

/**
 * A table (CSV rows or a spreadsheet's cells) as report lines: each row's cells, two spaces apart. A spreadsheet's date
 * cell is the day it shows (Excel keeps days at midnight UTC), written as an ISO date so the report's day is read; a
 * yes/no cell says nothing a report needs.
 */
export const tableToText = (rows: readonly (readonly (string | number | boolean | Date | null | undefined)[])[]) =>
  rows
    .map((r) => r.map(cellText).filter(Boolean).join('  '))
    .filter(Boolean)
    .join('\n');
const cellText = (c: string | number | boolean | Date | null | undefined) =>
  c === null || c === undefined || typeof c === 'boolean'
    ? ''
    : c instanceof Date
      ? Number.isNaN(c.getTime())
        ? ''
        : c.toISOString().slice(0, 10)
      : String(c).trim();

/**
 * The payment types, the platforms among them; they must add up to the bills total (billsTotal), to the paisa, once
 * gross is read as including tax.
 */
export const paymentSplit = (
  f: Pick<PosFields, 'card' | 'cash' | 'transfer' | 'guestCredit'> & Partial<Pick<PosFields, Platform>>,
) =>
  sum(
    [f.card ?? 0, f.cash ?? 0, f.transfer ?? 0, f.guestCredit ?? 0, f.swiggy ?? 0, f.zomato ?? 0, f.district ?? 0].map(
      (k) => k as Kobo,
    ),
  );

/**
 * Whether a report's taxes and transfers are split the way the books now post them: CGST, SGST and VAT adding up to
 * its taxes, and the UPI part of its transfers known. A report saved before the split has neither.
 */
export function isSplit(f: Pick<PosFields, 'taxesAndService' | 'cgst' | 'sgst' | 'vat' | 'transfer' | 'upi'>): boolean {
  const taxes = f.taxesAndService ?? 0,
    transfer = f.transfer ?? 0;
  const taxOk =
    taxes === 0 || (f.cgst !== null && f.sgst !== null && f.vat !== null && f.cgst + f.sgst + f.vat === taxes);
  const upiOk = transfer === 0 || (f.upi !== null && f.upi >= 0 && f.upi <= transfer);
  return taxOk && upiOk;
}

/** How a report's "gross" was read: already including GST and service charge, or a subtotal before them. */
export type GrossReading = 'with_tax' | 'before_tax';
export interface ReadGross {
  reading: GrossReading;
  gross: Kobo; // including tax and the round-off: what the gates check and the books post
  roundOff: Kobo; // what guests paid beyond (or short of) the report's figures, up to lineRounding; it posts into sales
}
/**
 * The figures a day's sales are read from. A floor outlet's report (built from its paid bills) also carries the service
 * charge, kept apart from `taxesAndService` (which is then GST only), and the tips, paid on top of the bills and inside
 * the card, cash and transfer totals. On a POS report both are absent or 0.
 */
export type SalesFigures = Pick<
  PosFields,
  'gross' | 'discounts' | 'taxesAndService' | 'card' | 'cash' | 'transfer' | 'guestCredit'
> &
  Partial<Pick<PosFields, Platform>> & { service?: Kobo | null; tips?: Kobo | null };

/**
 * Indian day-end reports print "gross" both ways: some include GST and service charge (guests paid gross less
 * discounts), others print a subtotal before them (guests paid gross less discounts plus taxes). Whichever the
 * payments fit is the reading, and gross is put in the including-tax form the gates and the books use. A gap up to
 * lineRounding is the bill-by-bill round-off and goes into sales. Payments that fit neither reading: null, and the
 * report doesn't add up.
 */
export function readGross(f: SalesFigures, policy: Pick<Policy, 'lineRounding'> = DEFAULT_POLICY): ReadGross | null {
  if (f.gross === null) return null;
  // Service charge kept apart is tax-like here: a gross printed before tax is before it too. Tips are on top of the bills.
  const taxes = (f.taxesAndService ?? 0) + (f.service ?? 0);
  const withTax = paymentSplit(f) - (f.tips ?? 0) - billsTotal(f); // what guests paid for the bills beyond gross less discounts
  const beforeTax = withTax - taxes; // ... beyond gross less discounts plus taxes
  const fits = (gap: number) => Math.abs(gap) <= policy.lineRounding;
  // The including-tax reading wins a tie (no taxes, or both within the round-off): it is how the report is read today.
  if (fits(withTax) && !(taxes > 0 && fits(beforeTax) && Math.abs(beforeTax) < Math.abs(withTax))) {
    return { reading: 'with_tax', gross: kobo(f.gross + withTax), roundOff: kobo(withTax) };
  }
  if (taxes > 0 && fits(beforeTax))
    return { reading: 'before_tax', gross: kobo(f.gross + taxes + beforeTax), roundOff: kobo(beforeTax) };
  return null;
}

/** How the counted cash compares with what the books say is in the cash counter. */
export function cashVerdict(difference: number, policy: Policy = DEFAULT_POLICY): 'ok' | 'explain' | 'owner' {
  const size = Math.abs(difference);
  return size <= policy.cashTolerance ? 'ok' : size <= policy.cashGmLimit ? 'explain' : 'owner';
}

export interface CloseState {
  report:
    (Omit<PosFields, 'service'> & { service?: Kobo | null; tips?: Kobo | null; channels?: Channels | null }) | null;
  slipTotal: Kobo | null;
  /** Voids on the day without a reason, and (at a floor outlet) voids still waiting for the GM's decision. */
  voidsUnexplained: number;
  voidsWaiting?: number;
  counted: boolean;
  cashDifference: number | null;
  cashNote: boolean;
  cashApproved: boolean;
  openExceptions: number;
  deliveriesOpen: number;
  /**
   * Only at a floor outlet: how many of the day's tables are still open, and whether a bill was paid (or reopened)
   * since the report was built from the bills. The report and slip gates then speak of the bills, and two gates join.
   */
  tables?: { open: number; stale: boolean } | null;
}
export interface Gate {
  key:
    | 'report'
    | 'tables'
    | 'fresh'
    | 'split'
    | 'channels'
    | 'taxes'
    | 'slip'
    | 'voids'
    | 'cash'
    | 'exceptions'
    | 'deliveries';
  label: string;
  ok: boolean;
  detail?: string;
}

/** Everything that must be true before the GM can close the day. The database checks the same gates at the moment of closing. */
export function closeGates(s: CloseState, policy: Policy = DEFAULT_POLICY): Gate[] {
  const r = s.report;
  // Gross read either way (readGross); a saved report is already in the including-tax form, so this is exact there.
  const adds = !!r && readGross(r, policy) !== null;
  const verdict = s.cashDifference === null ? null : cashVerdict(s.cashDifference, policy);
  const t = s.tables ?? null;
  const tips = r?.tips ?? 0;
  // The card the slip must match: the report's card total, card tips included (the terminal charged them).
  const card = r?.card ?? 0;
  const floor: Gate[] = t
    ? [
        {
          key: 'tables',
          label: 'No table still open',
          ok: t.open === 0,
          ...(t.open ? { detail: `${t.open} still open` } : {}),
        },
        {
          key: 'fresh',
          label: 'Report up to date with the bills',
          ok: !!r && !t.stale,
          ...(r && t.stale ? { detail: 'Build the report again' } : {}),
        },
      ]
    : [];
  return [
    { key: 'report', label: t ? 'Sales report built from the bills' : 'Sales report in', ok: !!r && r.gross !== null },
    ...floor,
    {
      key: 'split',
      label: tips > 0 ? 'Payments add up to the bills and tips' : 'Payments add up to the bills',
      ok: adds,
      ...(r && !adds
        ? {
            detail: `Payments ${formatRupees(paymentSplit(r))}, bills ${formatRupees(billsTotal(r))}${tips > 0 ? `, tips ${formatRupees(tips)}` : ''}`,
          }
        : {}),
    },
    // Only when the report gives its sales by channel: they must agree with the bills and what the platforms owe.
    ...(r?.channels && Object.keys(r.channels).length
      ? (() => {
          const bad = channelProblems(r);
          return [
            {
              key: 'channels' as const,
              label: 'Channels add up to the bills',
              ok: bad.length === 0,
              ...(bad.length ? { detail: bad[0] } : {}),
            },
          ];
        })()
      : []),
    // Only a report saved before the tax split can fail this: it is split once (read again, or typed) before the close.
    ...(r && !isSplit(r)
      ? [
          {
            key: 'taxes' as const,
            label: 'Taxes and UPI split',
            ok: false,
            detail: 'Read the report again, or type CGST, SGST, VAT and UPI',
          },
        ]
      : []),
    {
      key: 'slip',
      label: t ? 'Card slip matches the card paid on the bills' : 'Card slip matches the POS card total',
      ok: !!r && s.slipTotal !== null && s.slipTotal === card,
      ...(s.slipTotal === null
        ? { detail: 'Type the card slip total' }
        : r && s.slipTotal !== card
          ? {
              detail: `Slip ${formatRupees(s.slipTotal)}, ${t ? 'card on the bills' : 'POS card'} ${formatRupees(card)}`,
            }
          : {}),
    },
    {
      key: 'voids',
      label: 'Every void has a reason',
      ok: s.voidsUnexplained === 0 && !s.voidsWaiting,
      ...(s.voidsUnexplained
        ? { detail: `${s.voidsUnexplained} without a reason` }
        : s.voidsWaiting
          ? { detail: `${s.voidsWaiting} waiting for the GM` }
          : {}),
    },
    {
      key: 'cash',
      label: 'Cash counted, any difference explained',
      ok:
        s.counted &&
        (verdict === 'ok' ||
          (verdict === 'explain' && s.cashNote) ||
          (verdict === 'owner' && s.cashNote && s.cashApproved)),
      ...(!s.counted
        ? { detail: 'Count the cash' }
        : (verdict === 'explain' || verdict === 'owner') && !s.cashNote
          ? { detail: 'Explain the difference' }
          : verdict === 'owner' && !s.cashApproved
            ? { detail: 'The owner approves a difference this size' }
            : {}),
    },
    {
      key: 'exceptions',
      label: 'No bill from today waiting',
      ok: s.openExceptions === 0,
      ...(s.openExceptions ? { detail: `${s.openExceptions} waiting` } : {}),
    },
    {
      key: 'deliveries',
      label: 'Every expected delivery received or marked',
      ok: s.deliveriesOpen === 0,
      ...(s.deliveriesOpen ? { detail: `${s.deliveriesOpen} not accounted for` } : {}),
    },
  ];
}
