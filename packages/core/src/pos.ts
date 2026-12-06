import { type Kobo, formatRupees, kobo, parseRupees, sum } from './money';
import { DEFAULT_POLICY, type Policy } from './policy';

/**
 * The POS day-end report, read by code (never by Claude: these are the day's sales). Until a real report fixes the
 * format, the parser reads any "label  figure" layout: it matches each line's label to a field and takes the figure at
 * the end. Whatever it can't place is shown to the GM, who checks every field before it is saved.
 */
export const POS_PARSER_VERSION = 'pos-generic@3';

export interface PosFields {
  gross: Kobo | null; discounts: Kobo | null; taxesAndService: Kobo | null; covers: number | null; bills: number | null;
  card: Kobo | null; cash: Kobo | null; transfer: Kobo | null; guestCredit: Kobo | null;
}
export interface PosVoid { item: string; amount: Kobo }
export interface ParsedPos { fields: PosFields; voids: PosVoid[]; matched: string[]; unplaced: string[] }

type Key = keyof PosFields;
const ADDS: ReadonlySet<Key> = new Set<Key>(['taxesAndService', 'card', 'transfer']);
const COUNTS: ReadonlySet<Key> = new Set<Key>(['covers', 'bills']);
// First match wins, so "credit card" is card before "credit" is guest credit, and "net sales" is never gross.
const LABELS: [Key, RegExp][] = [
  ['card', /\b(card|cards|pos terminal|rupay|visa|master ?card|debit)\b/i],
  ['transfer', /\b(transfer|transfers|bank trf|trf|bank|upi|gpay|google pay|phonepe|paytm|neft|imps)\b/i],
  ['guestCredit', /\b(guest credit|on account|account|room charge|credit sales?|house account)\b/i],
  ['cash', /\bcash\b/i],
  ['discounts', /\bdiscounts?\b/i],
  ['taxesAndService', /\b(gst|cgst|sgst|igst|vat|tax|taxes|service charge|svc)\b/i], // VAT: a bar's alcohol carries state VAT, outside GST
  ['covers', /\b(covers|guests|pax)\b/i],
  ['bills', /\b(bills|checks|cheques|receipts|transactions|tickets)\b/i],
  ['gross', /\b(gross( sales)?|total sales|sales total)\b/i],
];
const SKIP = /\b(net|average|avg|per cover|per bill|total payments?|grand total|opening|closing|float)\b/i;
// The figure may carry ₹, Rs, Rs. or INR, is the last thing on the line and stands alone: "3.912.000" is unclear, never ₹0 or ₹3.91.
const FIGURE = /(?:^|\s)(-?(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?)\s*$/i;

const empty = (): PosFields => ({ gross: null, discounts: null, taxesAndService: null, covers: null, bills: null, card: null, cash: null, transfer: null, guestCredit: null });

export function parsePosText(text: string): ParsedPos {
  const fields = empty();
  const voids: PosVoid[] = [];
  const matched: string[] = [], unplaced: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || !/\d/.test(line)) continue;
    const fig = line.match(FIGURE);
    if (!fig) { unplaced.push(line); continue; }
    const label = line.slice(0, fig.index).replace(/[:=\-–]+\s*$/, '').trim();
    if (/^void(ed)?\b/i.test(label)) {
      try { voids.push({ item: label.replace(/^void(ed)?\b[:\s-]*/i, '').trim() || 'Void', amount: parseRupees(fig[1]!.replace(/\s/g, '')) }); matched.push(line); }
      catch { unplaced.push(line); }
      continue;
    }
    if (SKIP.test(label)) { unplaced.push(line); continue; }
    const key = LABELS.find(([, re]) => re.test(label))?.[0];
    if (!key) { unplaced.push(line); continue; }
    const value = fig[1]!.replace(/^(-?)(?:₹|rs\.?|inr)/i, '$1').replace(/\s/g, '');
    try {
      const n = COUNTS.has(key) ? (/^\d[\d,]*$/.test(value) ? Number(value.replace(/,/g, '')) : NaN) : parseRupees(value);
      if (Number.isNaN(n)) { unplaced.push(line); continue; }
      // Several tax, card or transfer lines add up (several taxes, card networks, UPI apps). Any other field takes its
      // first line; a second line for it is left unplaced for the GM (a second cash line may be a refund).
      if (fields[key] === null) (fields as Record<Key, number | null>)[key] = n;
      else if (ADDS.has(key)) (fields as Record<Key, number | null>)[key] = kobo((fields[key] as number) + n);
      else { unplaced.push(line); continue; }
      matched.push(line);
    } catch { unplaced.push(line); }
  }
  return { fields, voids, matched, unplaced };
}

/** The four payment types must add up to gross less discounts, to the paisa, once gross is read as including tax. */
export const netSales = (f: Pick<PosFields, 'gross' | 'discounts'>) => kobo((f.gross ?? 0) - (f.discounts ?? 0));
export const paymentSplit = (f: Pick<PosFields, 'card' | 'cash' | 'transfer' | 'guestCredit'>) => sum([f.card ?? 0, f.cash ?? 0, f.transfer ?? 0, f.guestCredit ?? 0].map((k) => k as Kobo));

/** How a report's "gross" was read: already including GST and service charge, or a subtotal before them. */
export type GrossReading = 'with_tax' | 'before_tax';
export interface ReadGross {
  reading: GrossReading;
  gross: Kobo;    // including tax and the round-off: what the gates check and the books post
  roundOff: Kobo; // what guests paid beyond (or short of) the report's figures, up to lineRounding; it posts into sales
}
/**
 * The figures a day's sales are read from. A floor outlet's report (built from its paid bills) also carries the service
 * charge, kept apart from `taxesAndService` (which is then GST only), and the tips, paid on top of the bills and inside
 * the card, cash and transfer totals. On a POS report both are absent or 0.
 */
export type SalesFigures = Pick<PosFields, 'gross' | 'discounts' | 'taxesAndService' | 'card' | 'cash' | 'transfer' | 'guestCredit'>
  & { service?: Kobo | null; tips?: Kobo | null };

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
  const withTax = paymentSplit(f) - (f.tips ?? 0) - netSales(f);  // what guests paid for the bills beyond gross less discounts
  const beforeTax = withTax - taxes;                               // ... beyond gross less discounts plus taxes
  const fits = (gap: number) => Math.abs(gap) <= policy.lineRounding;
  // The including-tax reading wins a tie (no taxes, or both within the round-off): it is how the report is read today.
  if (fits(withTax) && !(taxes > 0 && fits(beforeTax) && Math.abs(beforeTax) < Math.abs(withTax))) {
    return { reading: 'with_tax', gross: kobo(f.gross + withTax), roundOff: kobo(withTax) };
  }
  if (taxes > 0 && fits(beforeTax)) return { reading: 'before_tax', gross: kobo(f.gross + taxes + beforeTax), roundOff: kobo(beforeTax) };
  return null;
}

/** How the counted cash compares with what the books say is in the till. */
export function cashVerdict(difference: number, policy: Policy = DEFAULT_POLICY): 'ok' | 'explain' | 'owner' {
  const size = Math.abs(difference);
  return size <= policy.cashTolerance ? 'ok' : size <= policy.cashGmLimit ? 'explain' : 'owner';
}

export interface CloseState {
  report: (PosFields & { service?: Kobo | null; tips?: Kobo | null }) | null; voidsUnexplained: number; slipTotal: Kobo | null;
  counted: boolean; cashDifference: number | null; cashNote: boolean; cashApproved: boolean;
  openExceptions: number; deliveriesOpen: number;
  /**
   * Only at a floor outlet: how many of the day's tables are still open, and whether a bill was paid (or reopened)
   * since the report was built from the bills. The report and slip gates then speak of the bills, and two gates join.
   */
  tables?: { open: number; stale: boolean } | null;
}
export interface Gate {
  key: 'report' | 'tables' | 'fresh' | 'split' | 'slip' | 'voids' | 'cash' | 'exceptions' | 'deliveries'; label: string; ok: boolean; detail?: string;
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
  const floor: Gate[] = t ? [
    { key: 'tables', label: 'No table still open', ok: t.open === 0, ...(t.open ? { detail: `${t.open} still open` } : {}) },
    { key: 'fresh', label: 'Report up to date with the bills', ok: !!r && !t.stale, ...(r && t.stale ? { detail: 'Build the report again' } : {}) },
  ] : [];
  return [
    { key: 'report', label: t ? 'Sales report built from the bills' : 'Sales report in', ok: !!r && r.gross !== null },
    ...floor,
    { key: 'split', label: tips > 0 ? 'Payments add up to net sales and tips' : 'Payments add up to net sales', ok: adds,
      ...(r && !adds ? { detail: `Payments ${formatRupees(paymentSplit(r))}, net sales ${formatRupees(netSales(r))}${tips > 0 ? `, tips ${formatRupees(tips)}` : ''}` } : {}) },
    { key: 'slip', label: t ? 'Card slip matches the card paid on the bills' : 'Card slip matches the POS card total', ok: !!r && s.slipTotal !== null && s.slipTotal === card,
      ...(s.slipTotal === null ? { detail: 'Type the card slip total' }
        : r && s.slipTotal !== card ? { detail: `Slip ${formatRupees(s.slipTotal)}, ${t ? 'card on the bills' : 'POS card'} ${formatRupees(card)}` } : {}) },
    { key: 'voids', label: 'Every void has a reason', ok: s.voidsUnexplained === 0, ...(s.voidsUnexplained ? { detail: `${s.voidsUnexplained} without a reason` } : {}) },
    { key: 'cash', label: 'Cash counted, any difference explained', ok: s.counted && (verdict === 'ok' || (verdict === 'explain' && s.cashNote) || (verdict === 'owner' && s.cashNote && s.cashApproved)),
      ...(!s.counted ? { detail: 'Count the cash' } : (verdict === 'explain' || verdict === 'owner') && !s.cashNote ? { detail: 'Explain the difference' } : verdict === 'owner' && !s.cashApproved ? { detail: 'The owner approves a difference this size' } : {}) },
    { key: 'exceptions', label: 'No bill from today waiting', ok: s.openExceptions === 0, ...(s.openExceptions ? { detail: `${s.openExceptions} waiting` } : {}) },
    { key: 'deliveries', label: 'Every expected delivery received or marked', ok: s.deliveriesOpen === 0, ...(s.deliveriesOpen ? { detail: `${s.deliveriesOpen} not accounted for` } : {}) },
  ];
}
