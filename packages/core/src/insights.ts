import { ACCOUNTS } from './accounts';
import { basisPoints } from './money';
import { addDays } from './days';
import { COST_HEADS } from './costs';
import { ledgerNetSales, perCover, reportNetSales, serviceCharge } from './sales';

// The owner's Insights: the books summed by day (the ledger_by_day view) turned into periods, growth, cash flow and the
// comparison with the period before. Pure: the screen and every export use the same figures.
//
// Net sales is 4000 after 4900 discounts, before taxes and service charge (sales.ts: the one meaning everywhere). The
// service charge (4100) is income on its own line and counts in profit; the taxes aren't the restaurant's.
// Cost of sales is 5000/5100/5200 as posted: purchases count when they arrive, so it isn't a stock-adjusted figure.
// Cash flow is the movement of cash on hand (1000) and bank (1020) together, sorted by what caused it. Banking moves
// money between the two and nets to nothing; an opening balance is where the books start, not a flow.

export type Grain = 'day' | 'week' | 'month';
export type RangeKind = '4w' | '3m' | '12m' | 'ytd' | 'custom';
export interface Range {
  kind: RangeKind;
  from: string;
  to: string;
  grain: Grain;
}

/** One row of ledger_by_day. */
export interface LedgerDay {
  day: string;
  entry_type: string;
  account_code: string;
  debit_kobo: number;
  credit_kobo: number;
}
/** One day's sales report: what covers and spend per cover come from. */
export interface PosDay {
  business_date: string;
  gross_kobo: number;
  discounts_kobo: number;
  covers: number | null;
  taxes_kobo: number;
  service_charge_kobo: number;
}

/** A period cut short by the range (the week or month still running) is `partial`, so a chart can say so. */
export interface Period {
  key: string;
  from: string;
  to: string;
  label: string;
  short: string;
  partial: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parts = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), w: d.getUTCDay() };
};
const dayMonth = (iso: string) => {
  const p = parts(iso);
  return `${p.d} ${MONTHS[p.m]}`;
};

/** The Monday of the week a day falls in. */
export const weekStart = (iso: string) => addDays(iso, -((parts(iso).w + 6) % 7));
export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;
const monthEnd = (iso: string) =>
  addDays(
    `${(() => {
      const p = parts(iso);
      return p.m === 11 ? `${p.y + 1}-01` : `${p.y}-${String(p.m + 2).padStart(2, '0')}`;
    })()}-01`,
    -1,
  );
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** By day up to about six weeks, by week up to about half a year, by month beyond. */
export const grainFor = (from: string, to: string): Grain => {
  const n = daysBetween(from, to);
  return n <= 45 ? 'day' : n <= 200 ? 'week' : 'month';
};

/** The key of the period a day belongs to. */
export const periodKey = (day: string, grain: Grain) =>
  grain === 'day' ? day : grain === 'week' ? weekStart(day) : monthStart(day);

/** The periods covering from..to; the first and last are cut to the range. */
export function periods(from: string, to: string, grain: Grain): Period[] {
  const out: Period[] = [];
  let start = from;
  while (start <= to) {
    const natural = grain === 'day' ? start : grain === 'week' ? addDays(weekStart(start), 6) : monthEnd(start);
    const end = natural < to ? natural : to;
    const key = periodKey(start, grain);
    const p = parts(start);
    const partial = grain !== 'day' && (start !== key || end !== natural);
    const sofar = partial && end === to ? ' (so far)' : '';
    out.push(
      grain === 'day'
        ? { key, from: start, to: end, label: `${DAYS[p.w]} ${dayMonth(start)}`, short: dayMonth(start), partial }
        : grain === 'week'
          ? {
              key,
              from: start,
              to: end,
              label: `${dayMonth(start)} to ${dayMonth(end)}${sofar}`,
              short: dayMonth(key),
              partial,
            }
          : { key, from: start, to: end, label: `${MONTHS[p.m]} ${p.y}${sofar}`, short: MONTHS[p.m]!, partial },
    );
    start = addDays(end, 1);
  }
  return out;
}

/** The range a choice on the screen stands for, ending today (the business day). */
export function rangeFor(kind: RangeKind, today: string, custom?: { from?: string; to?: string }): Range {
  if (kind === 'custom' && custom?.from && custom?.to && custom.from <= custom.to)
    return { kind, from: custom.from, to: custom.to, grain: grainFor(custom.from, custom.to) };
  if (kind === '4w') return { kind, from: addDays(today, -27), to: today, grain: 'day' };
  if (kind === '12m') {
    const p = parts(today);
    const from = `${p.m === 11 ? p.y : p.y - 1}-${String(((p.m + 1) % 12) + 1).padStart(2, '0')}-01`;
    return { kind, from, to: today, grain: 'month' };
  }
  if (kind === 'ytd') return { kind, from: `${today.slice(0, 4)}-01-01`, to: today, grain: 'month' };
  return { kind: '3m', from: weekStart(addDays(today, -90)), to: today, grain: 'week' };
}

/** What a range is compared with: this year against the same dates last year, anything else against the span before it. */
export function previousRange(r: Range): Range {
  if (r.kind === 'ytd' || r.kind === '12m') {
    const back = (iso: string) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`.replace(/-02-29$/, '-02-28');
    return { ...r, from: back(r.from), to: back(r.to) };
  }
  const n = daysBetween(r.from, r.to);
  return { ...r, from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

const net = (rows: LedgerDay[], codes: (code: string) => boolean, side: 'debit' | 'credit') =>
  rows
    .filter((r) => codes(r.account_code))
    .reduce((t, r) => t + (side === 'debit' ? r.debit_kobo - r.credit_kobo : r.credit_kobo - r.debit_kobo), 0);

/** Every operating cost account: the heads a cost is typed to, the platforms' commission and deductions, and cash over and short. */
export const HEAD_CODES = [...COST_HEADS.map((h) => h.code as string), '6750', '6760', '6900'];
export const HEAD_NAMES: Record<string, string> = {
  ...Object.fromEntries(COST_HEADS.map((h) => [h.code, h.name])),
  '6750': ACCOUNTS['6750'].name,
  '6760': ACCOUNTS['6760'].name,
  '6900': 'Cash over and short',
};

export interface Growth {
  key: string;
  label: string;
  short: string;
  partial: boolean;
  netSales: number;
  serviceCharge: number;
  costOfSales: number;
  heads: Record<string, number>;
  operating: number;
  profit: number;
  purchaseToSalesBp: number | null;
  covers: number | null;
  avgSpend: number | null;
}

/** Totals for a set of ledger rows and POS days: what one period, or a whole range, comes to. */
export function figures(rows: LedgerDay[], pos: PosDay[]) {
  const netSales = ledgerNetSales(rows);
  const service = serviceCharge(rows);
  const costOfSales = net(rows, (c) => c === '5000' || c === '5100' || c === '5200', 'debit');
  const purchases = net(rows, (c) => c === '5000', 'debit');
  const heads = Object.fromEntries(HEAD_CODES.map((h) => [h, net(rows, (c) => c === h, 'debit')]));
  const operating = Object.values(heads).reduce((t, x) => t + x, 0);
  const counted = pos.filter((p) => p.covers);
  const covers = counted.length ? counted.reduce((t, p) => t + (p.covers ?? 0), 0) : null;
  // Spend per cover is the reports' own net sales over their covers: only days that counted covers.
  const spend = counted.reduce(
    (t, p) =>
      t +
      reportNetSales({
        gross: p.gross_kobo,
        discounts: p.discounts_kobo,
        taxesAndService: p.taxes_kobo,
        service: p.service_charge_kobo,
      }),
    0,
  );
  return {
    netSales,
    serviceCharge: service,
    costOfSales,
    heads,
    operating,
    profit: netSales + service - costOfSales - operating,
    // Purchases to sales is taken on net sales, after discounts: what the restaurant actually took in.
    purchaseToSalesBp: netSales > 0 ? basisPoints(purchases, netSales) : null,
    covers,
    avgSpend: perCover(spend, covers),
  };
}

const byPeriod = <T extends { day?: string; business_date?: string }>(items: T[], grain: Grain) => {
  const m = new Map<string, T[]>();
  for (const x of items) {
    const k = periodKey((x.day ?? x.business_date)!, grain);
    (m.get(k) ?? m.set(k, []).get(k)!).push(x);
  }
  return m;
};

/** Net sales, costs and profit, covers and average spend, period by period. */
export function growth(rows: LedgerDay[], pos: PosDay[], ps: Period[], grain: Grain): Growth[] {
  const r = byPeriod(rows, grain),
    p = byPeriod(pos, grain);
  return ps.map((x) => ({
    key: x.key,
    label: x.label,
    short: x.short,
    partial: x.partial,
    ...figures(r.get(x.key) ?? [], p.get(x.key) ?? []),
  }));
}

export type FlowIn = 'sales' | 'cards' | 'otherIn';
export type FlowOut = 'suppliers' | 'costs' | 'otherOut';
export const FLOW_LABEL: Record<FlowIn | FlowOut, string> = {
  sales: 'Cash and bank-transfer sales',
  cards: 'Card and UPI settlements',
  otherIn: 'Other money in',
  suppliers: 'Suppliers',
  costs: 'Costs',
  otherOut: 'Other money out',
};
const CASH = (c: string) => c === '1000' || c === '1020';

function flowCategory(type: string, delta: number): FlowIn | FlowOut | null {
  if (type === 'opening' || type === 'banking' || delta === 0) return null;
  if (delta > 0) return type === 'sales' ? 'sales' : type === 'settlement' ? 'cards' : 'otherIn';
  return type === 'payment' || type === 'purchase' || type === 'advance'
    ? 'suppliers'
    : type === 'cost'
      ? 'costs'
      : 'otherOut';
}

export interface Flow {
  key: string;
  label: string;
  short: string;
  partial: boolean;
  in: Record<FlowIn, number>;
  out: Record<FlowOut, number>;
  totalIn: number;
  totalOut: number;
  net: number;
  cash: number;
  bank: number;
}

/**
 * Money in and out of cash and bank, period by period, and what was left at the end of each. `opening` is the cash and
 * bank balance at the end of the day before the range starts.
 */
export function cashFlow(
  rows: LedgerDay[],
  opening: { cash: number; bank: number },
  ps: Period[],
  grain: Grain,
): Flow[] {
  const r = byPeriod(
    rows.filter((x) => CASH(x.account_code)),
    grain,
  );
  let cash = opening.cash,
    bank = opening.bank;
  return ps.map((p) => {
    const inn: Record<FlowIn, number> = { sales: 0, cards: 0, otherIn: 0 };
    const out: Record<FlowOut, number> = { suppliers: 0, costs: 0, otherOut: 0 };
    const mine = r.get(p.key) ?? [];
    // Net each day's entry type first, so a type that both pays in and out in a day counts once, as its balance.
    const perDayType = new Map<string, number>();
    for (const x of mine)
      perDayType.set(
        `${x.day}|${x.entry_type}`,
        (perDayType.get(`${x.day}|${x.entry_type}`) ?? 0) + x.debit_kobo - x.credit_kobo,
      );
    for (const [k, delta] of perDayType) {
      const cat = flowCategory(k.split('|')[1]!, delta);
      if (!cat) continue;
      if (delta > 0) inn[cat as FlowIn] += delta;
      else out[cat as FlowOut] += -delta;
    }
    for (const x of mine) {
      if (x.account_code === '1000') cash += x.debit_kobo - x.credit_kobo;
      else bank += x.debit_kobo - x.credit_kobo;
    }
    const totalIn = inn.sales + inn.cards + inn.otherIn,
      totalOut = out.suppliers + out.costs + out.otherOut;
    return {
      key: p.key,
      label: p.label,
      short: p.short,
      partial: p.partial,
      in: inn,
      out,
      totalIn,
      totalOut,
      net: totalIn - totalOut,
      cash,
      bank,
    };
  });
}

/** A figure beside the same figure for the period before: the change in basis points, or null with nothing to compare. */
export function compare(current: number | null, previous: number | null) {
  const changeBp =
    current === null || previous === null || previous === 0
      ? null
      : basisPoints(current - previous, Math.abs(previous));
  return { current, previous, changeBp };
}

export interface SpendSeries {
  key: string;
  label: string;
  total: number;
  shareBp: number | null;
}

/**
 * Where the money goes: purchases, then the biggest cost heads, the rest folded into "Other", so a chart never has more
 * than five series. Each with its share of net sales over the range.
 */
export function spendSeries(
  g: Growth[],
  heads = 3,
): { series: SpendSeries[]; rows: Record<string, number | string>[] } {
  const netSales = g.reduce((t, x) => t + x.netSales, 0);
  const share = (n: number) => (netSales > 0 ? basisPoints(n, netSales) : null);
  const headTotals = HEAD_CODES.map((h) => ({ h, total: g.reduce((t, x) => t + (x.heads[h] ?? 0), 0) }))
    .filter((x) => x.total > 0)
    .sort((a, b) => b.total - a.total);
  const top = headTotals.slice(0, heads).map((x) => x.h);
  const rest = headTotals.slice(heads).map((x) => x.h);
  const cos = g.reduce((t, x) => t + x.costOfSales, 0);
  const series: SpendSeries[] = [
    { key: 'purchases', label: 'Purchases', total: cos, shareBp: share(cos) },
    ...top.map((h) => {
      const total = headTotals.find((x) => x.h === h)!.total;
      return { key: `h${h}`, label: HEAD_NAMES[h] ?? h, total, shareBp: share(total) };
    }),
    ...(rest.length
      ? [
          (() => {
            const total = rest.reduce((t, h) => t + headTotals.find((x) => x.h === h)!.total, 0);
            return { key: 'other', label: 'Other costs', total, shareBp: share(total) };
          })(),
        ]
      : []),
  ];
  const rows = g.map((x) => ({
    key: x.key,
    short: x.short,
    label: x.label,
    partial: x.partial ? 1 : 0,
    purchases: x.costOfSales,
    ...Object.fromEntries(top.map((h) => [`h${h}`, x.heads[h] ?? 0])),
    ...(rest.length ? { other: rest.reduce((t, h) => t + (x.heads[h] ?? 0), 0) } : {}),
  }));
  return { series, rows };
}
