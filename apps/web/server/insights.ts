import {
  ACCOUNTS,
  addDays,
  cashFlow,
  compare,
  figures,
  growth,
  periods,
  previousRange,
  spendSeries,
  weekStart,
  type AccountCode,
  type Flow,
  type Growth,
  type LedgerDay,
  type Period,
  type PosDay,
  type Range,
  type SpendSeries,
} from '@kanjo/core';
import { ENTRY_LABEL, personNames, supplierBalances } from './books';
import { today as businessToday } from './dates';
import { rpc, select } from './db';
import { dues, type DueRow } from './payments';

// The owner's Insights: growth and cash flow over a range, and the data behind their exports. Everything is read as the owner,
// so the database decides what they may see; only the opening cash and bank balances come through the server's key, as
// on the Bank screen.

/** Reads past the database's 1,000-row page, a page at a time. */
async function selectAll<T>(who: { personId: string } | 'service', path: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await select<T>(who, `${path}&limit=1000&offset=${offset}`);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

/** The journal summed by day, entry type and account (the ledger_by_day function, which checks the owner's role itself). */
const ledger = (personId: string, outletId: string, from: string | null, to: string) =>
  selectAll<LedgerDay>(
    { personId },
    `rpc/ledger_by_day?p_outlet=${outletId}&p_to=${to}${from ? `&p_from=${from}` : ''}`,
  );

/** The POS report each closed day posted from: covers and average spend come from these. */
async function posDays(personId: string, outletId: string, from: string, to: string): Promise<PosDay[]> {
  const rows = await selectAll<{
    business_date: string;
    pos_reports: {
      gross_kobo: number;
      discounts_kobo: number;
      taxes_kobo: number;
      service_charge_kobo: number;
      covers: number | null;
    } | null;
  }>(
    { personId },
    `day_closes?select=business_date,pos_reports(gross_kobo,discounts_kobo,taxes_kobo,service_charge_kobo,covers)&outlet_id=eq.${outletId}&closed_at=not.is.null&business_date=gte.${from}&business_date=lte.${to}&order=business_date`,
  );
  return rows.filter((r) => r.pos_reports).map((r) => ({ business_date: r.business_date, ...r.pos_reports! }));
}

const balanceAt = (outletId: string, account: '1000' | '1020', through: string) =>
  rpc<number>('service', 'account_balance', {
    p_outlet: outletId,
    p_account: account,
    p_through: through,
    p_supplier: null,
  });

export interface Insights {
  range: Range;
  previous: Range;
  periods: Period[];
  growth: Growth[];
  previousGrowth: Growth[];
  flow: Flow[];
  spend: { series: SpendSeries[]; rows: Record<string, number | string>[] };
  totals: ReturnType<typeof figures>;
  before: ReturnType<typeof figures>;
  tiles: {
    netSales: ReturnType<typeof compare>;
    profit: ReturnType<typeof compare>;
    purchaseToSales: ReturnType<typeof compare>;
    avgSpend: ReturnType<typeof compare>;
  };
  opening: { cash: number; bank: number };
  closing: { cash: number; bank: number };
  due: DueRow[];
  dueTotal: number;
  salesPeriods: number;
}

export async function insights(personId: string, outletId: string, range: Range): Promise<Insights> {
  const previous = previousRange(range);
  const dayBefore = addDays(range.from, -1);
  const [rows, prevRows, pos, prevPos, cash, bank, owing] = await Promise.all([
    ledger(personId, outletId, range.from, range.to),
    ledger(personId, outletId, previous.from, previous.to),
    posDays(personId, outletId, range.from, range.to),
    posDays(personId, outletId, previous.from, previous.to),
    balanceAt(outletId, '1000', dayBefore),
    balanceAt(outletId, '1020', dayBefore),
    dues(personId, outletId),
  ]);
  const ps = periods(range.from, range.to, range.grain);
  // Today isn't closed yet, so a range ending today ends on a period still running, even when it's counted by day.
  const end = ps.at(-1);
  if (end && range.to === businessToday() && !end.partial)
    ps[ps.length - 1] = { ...end, partial: true, label: `${end.label} (so far)` };
  const g = growth(rows, pos, ps, range.grain);
  const prevG = growth(prevRows, prevPos, periods(previous.from, previous.to, previous.grain), previous.grain);
  const flow = cashFlow(rows, { cash: Number(cash), bank: Number(bank) }, ps, range.grain);
  const totals = figures(rows, pos),
    before = figures(prevRows, prevPos);
  const soon = addDays(businessToday(), 14);
  const due = owing
    .filter((d) => d.outstanding > 0 && d.due_date && d.due_date <= soon)
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!));
  const last = flow.at(-1);
  return {
    range,
    previous,
    periods: ps,
    growth: g,
    previousGrowth: prevG,
    flow,
    spend: spendSeries(g),
    totals,
    before,
    tiles: {
      netSales: compare(totals.netSales, before.netSales),
      profit: compare(totals.profit, before.profit),
      purchaseToSales: compare(totals.purchaseToSalesBp, before.purchaseToSalesBp),
      avgSpend: compare(totals.avgSpend, before.avgSpend),
    },
    opening: { cash: Number(cash), bank: Number(bank) },
    closing: { cash: last?.cash ?? Number(cash), bank: last?.bank ?? Number(bank) },
    due,
    dueTotal: due.reduce((t, d) => t + d.outstanding, 0),
    salesPeriods: g.filter((x) => x.netSales !== 0).length,
  };
}

/** Today's growth card: this week so far against the same days last week, and the last 14 days' net sales. */
export async function weekGlance(personId: string, outletId: string) {
  const today = businessToday();
  const monday = weekStart(today);
  const span = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000);
  const lastMonday = addDays(monday, -7);
  const from = [addDays(today, -13), lastMonday].sort()[0]!;
  const rows = await ledger(personId, outletId, from, today);
  const within = (a: string, b: string) => rows.filter((r) => r.day >= a && r.day <= b);
  // Up to the last day with sales in the books, so a day not yet closed doesn't look like a fall.
  const sold = [
    ...new Set(
      rows.filter((r) => r.day >= monday && (r.account_code === '4000' || r.account_code === '4100')).map((r) => r.day),
    ),
  ].sort();
  const through = sold.at(-1) ?? null;
  const n = through
    ? Math.round((Date.parse(`${through}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000)
    : span;
  const thisWeek = through ? figures(within(monday, through), []).netSales : 0;
  const lastWeek = figures(within(lastMonday, addDays(lastMonday, n)), []).netSales;
  const days = periods(addDays(today, -13), today, 'day');
  const spark = growth(rows, [], days, 'day').map((x) => ({ key: x.key, short: x.short, netSales: x.netSales }));
  return {
    thisWeek,
    lastWeek,
    through,
    monday,
    change: compare(through ? thisWeek : null, lastWeek),
    spark,
    any: spark.some((x) => x.netSales !== 0),
  };
}

// ---------------------------------------------------------------- exports

export interface TransactionRow {
  entryId: number;
  day: string;
  postedOn: string;
  type: string;
  memo: string;
  postedBy: string;
  postedAt: string;
  account: string;
  accountName: string;
  supplier: string;
  debit: number;
  credit: number;
  note: string;
}

/** Every journal line belonging to the range's days. Reversed entries are kept and marked, so nothing silently vanishes. */
export async function transactions(
  personId: string,
  outletId: string,
  from: string,
  to: string,
): Promise<TransactionRow[]> {
  const entries = await selectAll<{
    id: number;
    business_date: string;
    linked_business_date: string | null;
    entry_type: keyof typeof ENTRY_LABEL;
    memo: string;
    posted_by: string | null;
    posted_at: string;
    reverses_entry_id: number | null;
    journal_lines: { account_code: string; supplier_id: string | null; debit_kobo: number; credit_kobo: number }[];
  }>(
    { personId },
    `journal_entries?select=id,business_date,linked_business_date,entry_type,memo,posted_by,posted_at,reverses_entry_id,journal_lines(account_code,supplier_id,debit_kobo,credit_kobo)&outlet_id=eq.${outletId}` +
      `&or=(and(business_date.gte.${from},business_date.lte.${to}),and(linked_business_date.gte.${from},linked_business_date.lte.${to}))&order=business_date,id`,
  );
  const [names, sups] = await Promise.all([
    personNames(entries.map((e) => e.posted_by)),
    select<{ id: string; name: string }>({ personId }, `suppliers?select=id,name&outlet_id=eq.${outletId}`),
  ]);
  const reversed = new Set(entries.map((e) => e.reverses_entry_id).filter((x): x is number => !!x));
  const supplier = new Map(sups.map((s) => [s.id, s.name]));
  return entries
    .map((e) => ({ e, day: e.linked_business_date ?? e.business_date }))
    .filter(({ day }) => day >= from && day <= to)
    .sort((a, b) => a.day.localeCompare(b.day) || a.e.id - b.e.id)
    .flatMap(({ e, day }) =>
      e.journal_lines.map((l) => ({
        entryId: e.id,
        day,
        postedOn: e.business_date,
        type: ENTRY_LABEL[e.entry_type] ?? e.entry_type,
        memo: e.memo,
        postedBy: e.posted_by ? (names.get(e.posted_by) ?? 'Someone') : '',
        postedAt: e.posted_at,
        account: l.account_code,
        accountName: ACCOUNTS[l.account_code as AccountCode]?.name ?? l.account_code,
        supplier: l.supplier_id ? (supplier.get(l.supplier_id) ?? 'Supplier') : '',
        debit: l.debit_kobo,
        credit: l.credit_kobo,
        note: reversed.has(e.id)
          ? 'Reversed later'
          : e.reverses_entry_id
            ? `Reverses entry ${e.reverses_entry_id}`
            : e.linked_business_date
              ? `Posted late on ${e.business_date}`
              : '',
      })),
    );
}

/** What each supplier is owed now, the open bills with their due dates, and what was paid in the range. */
export async function supplierReport(personId: string, outletId: string, from: string, to: string) {
  const [balances, owing, paid] = await Promise.all([
    supplierBalances({ personId }, outletId),
    dues(personId, outletId),
    selectAll<{
      id: number;
      supplier_id: string;
      invoice_no: string | null;
      method: string | null;
      amount_kobo: number;
      business_date: string;
      advance: boolean;
    }>(
      { personId },
      `documents?select=id,supplier_id,invoice_no,method,amount_kobo,business_date,advance&outlet_id=eq.${outletId}&doc_type=eq.payment&status=eq.posted&business_date=gte.${from}&business_date=lte.${to}&order=business_date`,
    ),
  ]);
  const name = new Map(balances.map((b) => [b.supplier_id, b.name]));
  for (const d of owing) if (!name.has(d.supplier_id)) name.set(d.supplier_id, d.supplierName);
  return {
    balances: balances.filter((b) => b.owed_kobo !== 0).sort((a, b) => b.owed_kobo - a.owed_kobo),
    open: owing.filter((d) => d.outstanding > 0),
    paid: paid.map((p) => ({ ...p, supplier: name.get(p.supplier_id) ?? 'Supplier' })),
  };
}

export interface TrialBalance {
  lines: { code: string; name: string; debit: number; credit: number }[];
  debits: number;
  credits: number;
}

/** Every account's balance at the end of a day, built from the same daily sums as the charts. */
export async function trialBalanceAt(personId: string, outletId: string, to: string): Promise<TrialBalance> {
  const rows = await ledger(personId, outletId, null, to);
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.account_code, (by.get(r.account_code) ?? 0) + r.debit_kobo - r.credit_kobo);
  const lines = [...by.entries()]
    .filter(([, n]) => n !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, n]) => ({
      code,
      name: ACCOUNTS[code as AccountCode]?.name ?? code,
      debit: n > 0 ? n : 0,
      credit: n < 0 ? -n : 0,
    }));
  return { lines, debits: lines.reduce((t, l) => t + l.debit, 0), credits: lines.reduce((t, l) => t + l.credit, 0) };
}
