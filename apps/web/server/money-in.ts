import {
  type Platform,
  type PayoutFinding,
  type PayoutDay,
  type ReadPayout,
  type SettlementBatch,
  type Table,
  PLATFORMS,
  ageing,
  dayName,
  formatRupees,
  allocateOldest,
  csvTable,
  kobo,
  parseRupees,
  payoutChecks,
  platformPayout,
  readPayoutFile,
  readSettlementFile,
  settlementBatch,
} from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { XLSX_TYPE } from './storage';

// Money coming in, after the close: card and UPI settlements (one day or several, or part of one, less fees and the GST
// on them) and the platforms' payouts, read from their files or typed, then matched to the bank statement. Read as the
// person where row-level security allows; written only through the database functions.

type Who = { personId: string; outletId: string };
export type ActResult = { ok: true; note?: string } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
const wire = (e: {
  memo: string;
  ruleVersion: string;
  lines: { account: string; debit: number; credit: number }[];
}) => ({
  memo: e.memo,
  rule_version: e.ruleVersion,
  lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })),
});

// ---------------------------------------------------------------- files

const EXT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  txt: 'text/plain',
  xlsx: XLSX_TYPE,
  pdf: 'application/pdf',
};
/** A file's type, from its name when the browser didn't say (some send spreadsheets and CSVs with no type). */
export const fileType = (f: File) => f.type || EXT_TYPES[f.name.split('.').pop()?.toLowerCase() ?? ''] || '';

type XCell =
  | null
  | string
  | number
  | boolean
  | Date
  | { result?: unknown; text?: unknown; richText?: { text: string }[]; error?: string };
const plain = (v: XCell): Table[number][number] => {
  if (v === null || v === undefined || typeof v !== 'object' || v instanceof Date) return v as Table[number][number];
  if ('richText' in v && v.richText) return v.richText.map((t) => t.text).join('');
  if ('result' in v) return plain(v.result as XCell);
  if ('text' in v) return String(v.text);
  return null;
};
/** A CSV or Excel file as a table (an Excel file's first sheet). */
export async function readTable(file: File): Promise<{ ok: true; rows: Table } | { ok: false; message: string }> {
  const type = fileType(file);
  if (file.size === 0 || file.size > 5 * 1024 * 1024)
    return { ok: false, message: 'The file is empty or larger than 5 MB.' };
  if (type === 'text/csv' || type === 'text/plain') return { ok: true, rows: csvTable(await file.text()) };
  if (type !== XLSX_TYPE) return { ok: false, message: 'Upload the file as CSV or Excel (.xlsx).' };
  try {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    if (!ws) return { ok: false, message: 'The spreadsheet has no sheet in it.' };
    const rows: Table = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      rows.push((row.values as XCell[]).slice(1).map(plain));
    });
    return { ok: true, rows };
  } catch {
    return { ok: false, message: 'This spreadsheet couldn’t be opened. Save it again as .xlsx or CSV.' };
  }
}

// ---------------------------------------------------------------- what is still to arrive

export interface ToArrive {
  business_date: string;
  closed_at: string;
  card_sales: number;
  card_open: number;
  upi_sales: number;
  upi_open: number;
  card_part: boolean;
  upi_part: boolean;
}
/** Closed days with card or UPI money still to arrive, oldest first (after any settlement batches). */
export const moneyToArrive = (outletId: string) =>
  rpc<ToArrive[]>('service', 'money_to_arrive', { p_outlet: outletId });

export interface PlatformDay {
  business_date: string;
  sold: number;
  paid: number;
}
export interface PlatformTerms {
  platform: Platform;
  commission_bp: number;
  effective_from: string;
  note: string | null;
}
export interface PayoutRow {
  id: number;
  platform: Platform;
  paid_on: string;
  utr: string;
  period_from: string | null;
  period_to: string | null;
  orders_kobo: number;
  commission_kobo: number;
  commission_gst_kobo: number;
  tds_kobo: number;
  tcs_kobo: number;
  gst_paid_kobo: number;
  adjustments_kobo: number;
  net_kobo: number;
  statement_line_id: number | null;
}
export interface SettlementRow {
  id: number;
  channel: 'card' | 'upi';
  paid_on: string;
  reference: string;
  gross_kobo: number;
  fee_kobo: number;
  fee_gst_kobo: number;
  net_kobo: number;
  statement_line_id: number | null;
  settlement_days: { business_date: string; amount_kobo: number }[];
}
const PAYOUT_SELECT =
  'id,platform,paid_on,utr,period_from,period_to,orders_kobo,commission_kobo,commission_gst_kobo,tds_kobo,tcs_kobo,gst_paid_kobo,adjustments_kobo,net_kobo,statement_line_id';

/** The terms in force for a platform on a day: the latest set from that day or before. */
const termsOn = (terms: PlatformTerms[], platform: Platform, day: string) =>
  terms
    .filter((t) => t.platform === platform && t.effective_from <= day)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0] ?? null;

/**
 * Everything the reconcile screen shows of money coming in: card and UPI still to arrive and its ageing, each platform's
 * days still unpaid and their ageing, the terms, and the latest settlements and payouts.
 */
export async function moneyInView(personId: string, outletId: string) {
  const who = { personId };
  const [arrive, terms, payouts, settlements, ...days] = await Promise.all([
    moneyToArrive(outletId),
    select<PlatformTerms>(
      who,
      `platform_terms?select=platform,commission_bp,effective_from,note&outlet_id=eq.${outletId}&order=effective_from.desc`,
    ),
    select<PayoutRow>(
      who,
      `platform_payouts?select=${PAYOUT_SELECT}&outlet_id=eq.${outletId}&order=paid_on.desc,id.desc&limit=20`,
    ),
    select<SettlementRow>(
      who,
      `settlements?select=id,channel,paid_on,reference,gross_kobo,fee_kobo,fee_gst_kobo,net_kobo,statement_line_id,settlement_days(business_date,amount_kobo)&outlet_id=eq.${outletId}&order=paid_on.desc,id.desc&limit=20`,
    ),
    ...PLATFORMS.map((p) => rpc<PlatformDay[]>('service', 'platform_days', { p_outlet: outletId, p_platform: p })),
  ]);
  const now = today();
  const platforms = PLATFORMS.map((p, i) => {
    const rows = days[i] as PlatformDay[];
    const open = rows.map((d) => ({ date: d.business_date, open: d.sold - d.paid }));
    const owed = open.reduce((t, d) => t + Math.max(0, d.open), 0);
    return {
      platform: p,
      owed,
      days: rows,
      ageing: ageing(open, now),
      terms: termsOn(terms, p, now),
      // Days paid beyond what the report shows sold: an order the POS missed, or a payout read against the wrong day.
      overpaid: rows.filter((d) => d.paid > d.sold),
      oldestUnpaid: open.find((d) => d.open > 0)?.date ?? null,
    };
  }).filter((p) => p.days.length || p.terms);
  return {
    arrive,
    cardAgeing: ageing(
      arrive.map((d) => ({ date: d.business_date, open: d.card_open })),
      now,
    ),
    upiAgeing: ageing(
      arrive.map((d) => ({ date: d.business_date, open: d.upi_open })),
      now,
    ),
    platforms,
    terms,
    payouts,
    settlements,
  };
}
export type MoneyInView = Awaited<ReturnType<typeof moneyInView>>;

// ---------------------------------------------------------------- settlements

export interface SettlementInput {
  channel: 'card' | 'upi';
  paidOn: string;
  reference: string;
  gross: number;
  fee: number;
  feeGst: number;
  days: { date: string; amount: number }[];
  source: 'typed' | 'file';
}
export interface SettlementPreview extends SettlementBatch {
  channel: 'card' | 'upi' | null;
  allocated: boolean;
  recorded: boolean;
}

/**
 * A settlement file read into settlements, each checked against the days still waiting: a file without transaction
 * dates is allocated to the oldest days first; a day settled beyond what is waiting, a reference already recorded and
 * a settlement that doesn't add up are each a problem to fix before it is recorded.
 */
export async function previewSettlementFile(
  who: Who,
  file: File,
  channel: 'card' | 'upi' | null,
): Promise<{ ok: true; batches: SettlementPreview[]; unread: string[] } | { ok: false; message: string }> {
  const t = await readTable(file);
  if (!t.ok) return t;
  const r = readSettlementFile(t.rows);
  if (r.error) return { ok: false, message: `${r.error}.` };
  if (!r.batches.length) return { ok: false, message: 'No settlement could be read from the file.' };
  const [arrive, recorded] = await Promise.all([
    moneyToArrive(who.outletId),
    select<{ channel: string; reference: string }>(
      'service',
      `settlements?select=channel,reference&outlet_id=eq.${who.outletId}&reference=in.(${r.batches.map((b) => `"${b.reference.replace(/"/g, '')}"`).join(',')})`,
    ),
  ]);
  const left = {
    card: new Map(arrive.map((d) => [d.business_date, d.card_open])),
    upi: new Map(arrive.map((d) => [d.business_date, d.upi_open])),
  };
  const batches = r.batches.map((b): SettlementPreview => {
    const ch = b.channel ?? channel;
    const p: SettlementPreview = { ...b, channel: ch, allocated: false, recorded: false, problems: [...b.problems] };
    if (!ch) {
      p.problems.push('Say whether it is card or UPI');
      return p;
    }
    if (recorded.some((x) => x.channel === ch && x.reference === b.reference)) {
      p.recorded = true;
      p.problems.push('Already recorded');
      return p;
    }
    const open = left[ch];
    if (!p.days.length) {
      const a = allocateOldest(
        [...open].map(([date, o]) => ({ date, open: o })),
        b.gross,
      );
      if (!a) p.problems.push(`More than the ${ch === 'card' ? 'card' : 'UPI'} sales still waiting`);
      else {
        p.days = a;
        p.allocated = true;
      }
    }
    for (const d of p.days) {
      const o = open.get(d.date) ?? 0;
      if (d.amount > o)
        p.problems.push(
          o
            ? `${dayName(d.date)} has only ${formatRupees(kobo(o))} still waiting`
            : `${dayName(d.date)} has nothing waiting: not closed yet, or already settled`,
        );
      else open.set(d.date, o - d.amount); // a later settlement in the same file sees what this one leaves
    }
    if (!p.paidOn) p.paidOn = today();
    return p;
  });
  return { ok: true, batches, unread: r.unread };
}

/** One settlement, typed or from a file: the database checks every day against what is still waiting. */
export async function recordSettlement(who: Who, s: SettlementInput): Promise<ActResult> {
  if (!['card', 'upi'].includes(s.channel)) return { ok: false, message: 'Say whether it is card or UPI.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.paidOn)) return { ok: false, message: 'Pick the day the money arrived.' };
  let e: ReturnType<typeof settlementBatch>;
  try {
    e = settlementBatch({
      outletId: who.outletId,
      businessDate: s.paidOn,
      idempotencyKey: `settlement:${s.channel}:${s.reference}`,
      channel: s.channel,
      gross: kobo(s.gross),
      fee: kobo(s.fee),
      feeGst: kobo(s.feeGst),
      reference: s.reference.trim() || '-',
    });
  } catch (x) {
    return { ok: false, message: `${(x as Error).message}.` };
  }
  try {
    await rpc('service', 'record_settlement', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_channel: s.channel,
      p_paid_on: s.paidOn,
      p_reference: s.reference,
      p_gross: s.gross,
      p_fee: s.fee,
      p_fee_gst: s.feeGst,
      p_days: s.days.map((d) => ({ date: d.date, amount_kobo: d.amount })),
      p_source: s.source,
      p_entry: wire(e),
    });
    return { ok: true };
  } catch (x) {
    return { ok: false, message: message(x) };
  }
}

/** A settlement typed from the bank statement or the acquirer's email: the days picked, what reached the bank, the fee and its GST. */
export function typedSettlement(input: {
  channel: 'card' | 'upi';
  paidOn: string;
  reference: string;
  received: string;
  fee: string;
  feeGst: string;
  days: { date: string; amount: string }[];
}): SettlementInput | string {
  const money = (v: string, what: string) => {
    if (!v.trim()) return 0;
    try {
      return parseRupees(v);
    } catch {
      return `The ${what} "${v}" is unclear.`;
    }
  };
  const fee = money(input.fee, 'fee'),
    feeGst = money(input.feeGst, 'GST on the fee'),
    received = money(input.received, 'amount received');
  for (const x of [fee, feeGst, received]) if (typeof x === 'string') return x;
  const days: { date: string; amount: number }[] = [];
  for (const d of input.days) {
    const a = money(d.amount, `amount for ${d.date}`);
    if (typeof a === 'string') return a;
    if (a > 0) days.push({ date: d.date, amount: a });
  }
  if (!days.length) return 'Pick the days it clears.';
  const gross = days.reduce((t, d) => t + d.amount, 0);
  if ((received as number) + (fee as number) + (feeGst as number) !== gross) {
    return `Received, fee and GST on the fee come to ${formatRupees(kobo((received as number) + (fee as number) + (feeGst as number)))}, the days to ${formatRupees(kobo(gross))}. They must be equal.`;
  }
  return {
    channel: input.channel,
    paidOn: input.paidOn,
    reference: input.reference,
    gross,
    fee: fee as number,
    feeGst: feeGst as number,
    days,
    source: 'typed',
  };
}

// ---------------------------------------------------------------- platform payouts

export interface PayoutPreview extends ReadPayout {
  checks: { days: PayoutDay[]; findings: PayoutFinding[]; commissionBp: number | null };
  recorded: boolean;
  agreedBp: number | null;
}

/** A payout annexure read into payouts, each checked order by order against the day reports and earlier payouts. */
export async function previewPayoutFile(
  who: Who,
  file: File,
  platform: Platform,
): Promise<{ ok: true; payouts: PayoutPreview[]; unread: string[] } | { ok: false; message: string }> {
  if (!PLATFORMS.includes(platform)) return { ok: false, message: 'Pick Swiggy, Zomato or District.' };
  const t = await readTable(file);
  if (!t.ok) return t;
  const r = readPayoutFile(t.rows);
  if (r.error) return { ok: false, message: `${r.error}.` };
  if (!r.payouts.length) return { ok: false, message: 'No payout could be read from the file.' };
  const refs = r.payouts.flatMap((p) => p.lines.map((l) => l.ref));
  const [days, terms, paid, recorded] = await Promise.all([
    rpc<PlatformDay[]>('service', 'platform_days', { p_outlet: who.outletId, p_platform: platform }),
    select<PlatformTerms>(
      'service',
      `platform_terms?select=platform,commission_bp,effective_from,note&outlet_id=eq.${who.outletId}&platform=eq.${platform}`,
    ),
    // Orders already paid, looked up in slices so a long annexure doesn't make an over-long address.
    Promise.all(
      Array.from({ length: Math.ceil(refs.length / 150) }, (_, i) => refs.slice(i * 150, i * 150 + 150)).map((slice) =>
        select<{ order_ref: string }>(
          'service',
          `platform_payout_orders?select=order_ref&outlet_id=eq.${who.outletId}&platform=eq.${platform}&order_ref=in.(${slice.map((x) => `"${x.replace(/"/g, '')}"`).join(',')})`,
        ),
      ),
    ).then((x) => x.flat()),
    select<{ utr: string }>(
      'service',
      `platform_payouts?select=utr&outlet_id=eq.${who.outletId}&platform=eq.${platform}`,
    ),
  ]);
  const sold = Object.fromEntries(days.map((d) => [d.business_date, d.sold]));
  const before = Object.fromEntries(days.map((d) => [d.business_date, d.paid]));
  const paidRefs = new Set(paid.map((p) => p.order_ref));
  const payouts = r.payouts.map((p): PayoutPreview => {
    const agreed = termsOn(terms, platform, p.periodTo ?? p.paidOn ?? today());
    return {
      ...p,
      paidOn: p.paidOn ?? today(),
      agreedBp: agreed?.commission_bp ?? null,
      recorded: !!p.utr && recorded.some((x) => x.utr === p.utr),
      checks: payoutChecks({
        platform,
        payout: p,
        soldByDay: sold,
        paidByDay: before,
        commissionBp: agreed?.commission_bp ?? null,
        paidRefs,
      }),
    };
  });
  return { ok: true, payouts, unread: r.unread };
}

export interface PayoutInput {
  utr: string;
  paidOn: string;
  periodFrom: string | null;
  periodTo: string | null;
  orders: number;
  commission: number;
  commissionGst: number;
  tds: number;
  tcs: number;
  gstPaid: number;
  adjustments: number;
  net: number;
  lines: { ref: string; date: string | null; value: number; commission: number | null; net: number | null }[];
}
/** A payout as read (and checked): the order value cleared from the platform's receivable, each deduction to its account. */
export async function recordPayout(
  who: Who,
  platform: Platform,
  p: PayoutInput,
  source: 'typed' | 'file',
): Promise<ActResult> {
  if (!PLATFORMS.includes(platform)) return { ok: false, message: 'Pick Swiggy, Zomato or District.' };
  if (!p.utr?.trim()) return { ok: false, message: 'Give the payout’s UTR (the bank’s reference for it).' };
  let e: ReturnType<typeof platformPayout>;
  try {
    e = platformPayout({
      outletId: who.outletId,
      businessDate: p.paidOn,
      idempotencyKey: `payout:${platform}:${p.utr}`,
      platform,
      utr: p.utr.trim(),
      orders: kobo(p.orders),
      commission: kobo(p.commission),
      commissionGst: kobo(p.commissionGst),
      tds: kobo(p.tds),
      tcs: kobo(p.tcs),
      gstPaid: kobo(p.gstPaid),
      adjustments: p.adjustments,
      net: kobo(p.net),
    });
  } catch (x) {
    return { ok: false, message: `${(x as Error).message}.` };
  }
  try {
    await rpc('service', 'record_platform_payout', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_platform: platform,
      p_payout: {
        paid_on: p.paidOn,
        utr: p.utr.trim(),
        period_from: p.periodFrom,
        period_to: p.periodTo,
        orders_kobo: p.orders,
        commission_kobo: p.commission,
        commission_gst_kobo: p.commissionGst,
        tds_kobo: p.tds,
        tcs_kobo: p.tcs,
        gst_paid_kobo: p.gstPaid,
        adjustments_kobo: p.adjustments,
        net_kobo: p.net,
      },
      p_orders: p.lines.map((l) => ({
        order_ref: l.ref,
        order_date: l.date,
        order_kobo: l.value,
        commission_kobo: l.commission,
        net_kobo: l.net,
      })),
      p_source: source,
      p_entry: wire(e),
    });
    return { ok: true };
  } catch (x) {
    return { ok: false, message: message(x) };
  }
}

/** What a platform charges, from a day: the payout check compares the commission it took with this. */
export async function setPlatformTerms(
  who: Who,
  platform: Platform,
  percent: string,
  from: string,
  note: string,
): Promise<ActResult> {
  const pct = Number(percent.replace('%', '').trim());
  if (!Number.isFinite(pct) || pct < 0 || pct > 100)
    return { ok: false, message: 'Type the commission as a percentage, like 22.5.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return { ok: false, message: 'Pick the day the terms start.' };
  try {
    await rpc('service', 'set_platform_terms', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_platform: platform,
      p_commission_bp: Math.round(pct * 100),
      p_from: from,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (x) {
    return { ok: false, message: message(x) };
  }
}

// ---------------------------------------------------------------- the bank statement: money in

export interface MoneyInCandidate {
  kind: 'settlement' | 'payout';
  id: number;
  label: string;
  net: number;
  on: string;
}
/** Settlements and payouts not yet found on the bank statement: what a money-in line can be matched to. */
export async function unmatchedMoneyIn(personId: string, outletId: string): Promise<MoneyInCandidate[]> {
  const who = { personId };
  const [s, p] = await Promise.all([
    select<{ id: number; channel: string; reference: string; net_kobo: number; paid_on: string }>(
      who,
      `settlements?select=id,channel,reference,net_kobo,paid_on&outlet_id=eq.${outletId}&statement_line_id=is.null&net_kobo=gt.0&order=paid_on`,
    ),
    select<{ id: number; platform: Platform; utr: string; net_kobo: number; paid_on: string }>(
      who,
      `platform_payouts?select=id,platform,utr,net_kobo,paid_on&outlet_id=eq.${outletId}&statement_line_id=is.null&net_kobo=gt.0&order=paid_on`,
    ),
  ]);
  const names: Record<string, string> = {
    card: 'Card settlement',
    upi: 'UPI settlement',
    swiggy: 'Swiggy payout',
    zomato: 'Zomato payout',
    district: 'District payout',
  };
  return [
    ...s.map((x) => ({
      kind: 'settlement' as const,
      id: x.id,
      label: `${names[x.channel]} ${x.reference}`,
      net: x.net_kobo,
      on: x.paid_on,
    })),
    ...p.map((x) => ({
      kind: 'payout' as const,
      id: x.id,
      label: `${names[x.platform]} ${x.utr}`,
      net: x.net_kobo,
      on: x.paid_on,
    })),
  ];
}
export const matchMoneyIn = (who: Who, lineId: number, kind: 'settlement' | 'payout', id: number) =>
  rpc('service', 'match_money_in', { p_line: lineId, p_kind: kind, p_id: id, p_by: who.personId }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );
