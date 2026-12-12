import {
  type Channel,
  type Channels,
  type GrossReading,
  type Kobo,
  CHANNELS,
  POS_PARSER_VERSION,
  banking,
  cashCount,
  closeGates,
  csvTable,
  isSplit,
  kobo,
  missingDays,
  parseRupees,
  readGross,
  salesDay,
  settlement,
  tableToText,
  upiSettlement,
} from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { expectedDeliveries } from './orders';
import { activePolicy } from './policy';
import { fileType, readTable } from './money-in';
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES, PHOTO_TYPES, XLSX_TYPE, putDocument, sha256Of } from './storage';

// Closing the day: the GM's checklist, the blind cash count and the close the database re-checks; then the accountant's
// card and UPI settlements, which make the day final. Read as the person; written only through the database functions.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
export type ActResult = { ok: true } | { ok: false; message: string };
const act = async (work: () => Promise<unknown>): Promise<ActResult> => {
  try {
    await work();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
};

export interface DayClose {
  outlet_id: string;
  business_date: string;
  report_id: number | null;
  slip_total_kobo: number | null;
  banked_kobo: number;
  bank_reference: string | null;
  counted_kobo: number | null;
  expected_kobo: number | null;
  counted_by: string | null;
  counted_at: string | null;
  cash_note: string | null;
  cash_approved_by: string | null;
  closed_by: string | null;
  closed_at: string | null;
  seal: string | null;
  clean: boolean | null;
  settled_at: string | null;
  upi_settled_at: string | null;
}
export interface PosReport {
  id: number;
  business_date: string;
  source: 'paste' | 'typed' | 'email' | 'upload' | 'tables';
  raw_text: string | null;
  parser_version: string | null;
  file_path: string | null;
  file_mime: string | null;
  gross_kobo: number;
  discounts_kobo: number;
  taxes_kobo: number;
  covers: number | null;
  bills: number | null;
  card_kobo: number;
  cash_kobo: number;
  transfer_kobo: number;
  guest_credit_kobo: number;
  created_by: string;
  created_at: string;
  gross_read: GrossReading | null;
  round_off_kobo: number; // gross_kobo is in the including-tax form, round-off in it
  // Built from a floor outlet's bills (source 'tables'): taxes_kobo is then GST only, the service charge and the tips are
  // apart (card, cash and transfer include the tips). 0 on any other report, whose taxes_kobo is GST and service together.
  service_charge_kobo: number;
  tips_kobo: number;
  // Since the tax split: CGST, SGST and VAT adding up to taxes_kobo, and the UPI part of transfer_kobo. All null on a
  // report saved before it (its taxes post to 2300 and its UPI to the bank); split_of names the report a split copies.
  cgst_kobo: number | null;
  sgst_kobo: number | null;
  vat_kobo: number | null;
  upi_kobo: number | null;
  split_of: number | null;
  // Phase 3: what each platform owes for the day (part of the payments), the sales by channel if the report gives
  // them, and the report this one replaced, with why (a replacement after the cash count must say).
  swiggy_kobo: number;
  zomato_kobo: number;
  district_kobo: number;
  channels: Partial<Record<Channel, { sales: number; orders: number | null }>> | null;
  replaces: number | null;
  replace_reason: string | null;
}
/** A floor outlet's day from its paid bills (the database's tables_day_summary): what its report is built from. */
export interface TablesDay {
  outlet_id: string;
  business_date: string;
  bills: number;
  covers: number;
  dishes: number;
  discounts: number;
  service: number;
  cgst: number;
  sgst: number;
  taxes: number;
  gross: number;
  tips: number;
  card: number;
  cash: number;
  transfer: number;
  upi: number;
  open_tables: number;
  open_labels: string[];
  last_paid_at: string | null;
}
/**
 * A void of the day, wherever it was made (the database's day_void_list): on the POS report ('report', explained at the
 * close), on a table ('floor', waiting for the GM or approved), or a dish cancelled before it was cooked ('cancel',
 * listed only: nothing was made or charged).
 */
export interface DayVoid {
  kind: 'report' | 'floor' | 'cancel';
  ref: number;
  item: string;
  amount_kobo: number;
  reason: string | null;
  status: 'explained' | 'unexplained' | 'requested' | 'approved' | 'cancelled';
  decided_by: string | null;
  at: string | null;
}
export interface StaffEntry {
  id: number;
  memo: string;
  posted_by: string;
  posted_at: string;
  entry_confirmations: { confirmed_by: string } | null;
  journal_lines: { debit_kobo: number }[];
}

const CLOSE_SELECT =
  'outlet_id,business_date,report_id,slip_total_kobo,banked_kobo,bank_reference,counted_kobo,expected_kobo,counted_by,counted_at,cash_note,cash_approved_by,closed_by,closed_at,seal,clean,settled_at,upi_settled_at';
const REPORT_SELECT =
  'id,business_date,source,raw_text,parser_version,file_path,file_mime,gross_kobo,discounts_kobo,taxes_kobo,covers,bills,card_kobo,cash_kobo,transfer_kobo,guest_credit_kobo,created_by,created_at,gross_read,round_off_kobo,service_charge_kobo,tips_kobo,cgst_kobo,sgst_kobo,vat_kobo,upi_kobo,split_of,swiggy_kobo,zomato_kobo,district_kobo,channels,replaces,replace_reason';

export const reportFields = (r: PosReport) => ({
  gross: kobo(r.gross_kobo),
  discounts: kobo(r.discounts_kobo),
  taxesAndService: kobo(r.taxes_kobo),
  covers: r.covers,
  bills: r.bills,
  card: kobo(r.card_kobo),
  cash: kobo(r.cash_kobo),
  transfer: kobo(r.transfer_kobo),
  guestCredit: kobo(r.guest_credit_kobo),
  service: kobo(r.service_charge_kobo ?? 0),
  tips: kobo(r.tips_kobo ?? 0),
  cgst: r.cgst_kobo === null ? null : kobo(r.cgst_kobo),
  sgst: r.sgst_kobo === null ? null : kobo(r.sgst_kobo),
  vat: r.vat_kobo === null ? null : kobo(r.vat_kobo),
  upi: r.upi_kobo === null ? null : kobo(r.upi_kobo),
  swiggy: kobo(r.swiggy_kobo ?? 0),
  zomato: kobo(r.zomato_kobo ?? 0),
  district: kobo(r.district_kobo ?? 0),
  channels: (r.channels ?? null) as Channels | null,
});
/** Whether a saved report is split the way the books now post it (see isSplit); a report from before isn't. */
export const reportSplit = (r: PosReport) => isSplit(reportFields(r));

/**
 * Whether a report built from the bills still has every bill in it: the same figures the database compares before it
 * takes the count (tables_report_matches). A paid, reopened or re-paid bill since the build makes it stale.
 */
export const reportMatches = (r: PosReport, t: TablesDay) =>
  r.source === 'tables' &&
  r.business_date === t.business_date &&
  r.bills === t.bills &&
  r.covers === t.covers &&
  r.gross_kobo === t.gross &&
  r.discounts_kobo === t.discounts &&
  r.taxes_kobo === t.taxes &&
  r.service_charge_kobo === t.service &&
  r.tips_kobo === t.tips &&
  r.card_kobo === t.card &&
  r.cash_kobo === t.cash &&
  r.transfer_kobo === t.transfer &&
  r.guest_credit_kobo === 0 &&
  // The split is compared once there is one: a report built before it is split (split_pos_report) from the same bills.
  (r.cgst_kobo === null ||
    (r.cgst_kobo === t.cgst && r.sgst_kobo === t.sgst && r.vat_kobo === 0 && r.upi_kobo === t.upi));

/**
 * Everything the close screen shows, and the gates the database will check when the GM presses Close. At a floor
 * outlet (floorOn) the day's paid bills are summed too: the report is built from them, and the count waits for every
 * table and for a report that has every bill.
 */
export async function closeState(personId: string, outletId: string, date: string, floor = false) {
  const who = { personId };
  const [[close], deliveries, waiting, entries, policy, tables] = await Promise.all([
    select<DayClose>(who, `day_closes?select=${CLOSE_SELECT}&outlet_id=eq.${outletId}&business_date=eq.${date}`),
    expectedDeliveries(personId, outletId, date),
    select<{ id: number; documents: { business_date: string | null } }>(
      who,
      `exceptions?select=id,documents!inner(business_date)&outlet_id=eq.${outletId}&status=eq.open&documents.business_date=eq.${date}`,
    ),
    select<StaffEntry>(
      who,
      `journal_entries?select=id,memo,posted_by,posted_at,entry_confirmations(confirmed_by),journal_lines(debit_kobo)&outlet_id=eq.${outletId}&business_date=eq.${date}&entry_type=eq.purchase&order=id`,
    ),
    activePolicy(outletId, date),
    floor
      ? rpc<TablesDay>('service', 'tables_day_summary', { p_outlet: outletId, p_date: date })
      : Promise.resolve(null),
  ]);
  // The day's voids are read live, from the report and from the tables: a floor void reaches the void check too.
  const [report, voids] = await Promise.all([
    close?.report_id
      ? select<PosReport>(who, `pos_reports?select=${REPORT_SELECT}&id=eq.${close.report_id}`).then((r) => r[0] ?? null)
      : Promise.resolve(null),
    rpc<DayVoid[]>('service', 'day_void_list', { p_outlet: outletId, p_date: date }),
  ]);
  const counted = close?.counted_kobo !== null && close?.counted_kobo !== undefined;
  const difference = counted && close!.expected_kobo !== null ? close!.counted_kobo! - close!.expected_kobo : null;
  const stale = !!tables && !!report && !reportMatches(report, tables);
  const gates = closeGates(
    {
      report: report ? reportFields(report) : null,
      voidsUnexplained: voids.filter((v) => v.status === 'unexplained').length,
      voidsWaiting: voids.filter((v) => v.status === 'requested').length,
      slipTotal:
        close?.slip_total_kobo === null || close?.slip_total_kobo === undefined ? null : kobo(close.slip_total_kobo),
      counted,
      cashDifference: difference,
      cashNote: !!close?.cash_note,
      cashApproved: !!close?.cash_approved_by,
      openExceptions: waiting.length,
      deliveriesOpen: deliveries.filter((d) => d.status === 'expected').length,
      tables: tables ? { open: tables.open_tables, stale } : null,
    },
    policy,
  );
  return {
    close: close ?? null,
    report,
    voids,
    deliveries,
    waiting: waiting.length,
    entries,
    difference,
    gates,
    policy,
    tables,
    stale,
  };
}
export type CloseView = Awaited<ReturnType<typeof closeState>>;

export interface ReportInput {
  source: 'paste' | 'typed' | 'upload';
  raw: string;
  gross: string;
  discounts: string;
  cgst: string;
  sgst: string;
  vat: string;
  service: string;
  covers: string;
  bills: string;
  card: string;
  cash: string;
  upi: string;
  transfer: string;
  guestCredit: string; // transfer: bank transfers, apart from UPI
  swiggy?: string;
  zomato?: string;
  district?: string; // what each platform owes for the day
  /** The sales by channel, as read or typed: each with its sales and, if known, its orders. */
  channels?: Partial<Record<Channel, { sales: string; orders: string }>>;
  voids: { item: string; amount: string }[];
  /** The day the report says it is for, and whether it covers several days, as the parser read them. */
  reportDate?: string | null;
  dateRange?: { from: string; to: string } | null;
  parser?: string | null;
  /** Why a saved report is being replaced (needed once the cash is counted). */
  replaceReason?: string;
}

export type FileReading =
  { ok: true; kind: 'text'; text: string } | { ok: true; kind: 'photo' } | { ok: false; message: string };
/**
 * What an uploaded POS report says, read by code: a text or CSV file as it is, a PDF's text layer. A photo of the
 * printout can't be read by code; it is kept with the report and the GM types the figures from it.
 */
export async function readPosFile(file: File): Promise<FileReading> {
  const type = fileType(file);
  if (!DOCUMENT_TYPES[type])
    return { ok: false, message: 'Upload the report as a text, CSV, Excel or PDF file, or a photo.' };
  if (file.size === 0 || file.size > MAX_DOCUMENT_BYTES)
    return { ok: false, message: 'The file is empty or larger than 5 MB.' };
  if (PHOTO_TYPES[type]) return { ok: true, kind: 'photo' };
  // A table (CSV or an Excel export, as Petpooja gives its day-end summary): each row becomes a line, its cells apart.
  if (type === 'text/csv') return { ok: true, kind: 'text', text: tableToText(csvTable(await file.text())) };
  if (type === XLSX_TYPE) {
    const t = await readTable(file);
    return t.ok ? { ok: true, kind: 'text', text: tableToText(t.rows) } : t;
  }
  if (type !== 'application/pdf') return { ok: true, kind: 'text', text: await file.text() };
  try {
    const { extractText } = await import('unpdf');
    const { text } = await extractText(new Uint8Array(await file.arrayBuffer()), { mergePages: true });
    return text.trim()
      ? { ok: true, kind: 'text', text }
      : {
          ok: false,
          message:
            'This PDF has no text in it (it may be a scan). Type the figures from it; it is kept with the report.',
        };
  } catch {
    return { ok: false, message: 'This PDF couldn’t be opened. Type the figures from the printout.' };
  }
}

export async function saveReport(
  who: Who,
  date: string,
  input: ReportInput,
  file: File | null = null,
  emailId: number | null = null,
): Promise<ActResult> {
  // A page opened before the taxes were split sends the old fields: it is reloaded rather than saved without them.
  if (
    [input.cgst, input.sgst, input.vat, input.service, input.upi, input.transfer].some((v) => typeof v !== 'string')
  ) {
    return { ok: false, message: 'This page is out of date. Reload it and enter the report again.' };
  }
  const money = (v: string, what: string, required = false): number | string => {
    if (!v.trim()) return required ? `Type the ${what}.` : 0;
    try {
      return parseRupees(v);
    } catch {
      return `The ${what} "${v}" is unclear. Type it as printed, like 39,12,000.`;
    }
  };
  const count = (v: string, what: string): number | null | string =>
    !v.trim()
      ? null
      : /^\d[\d,]*$/.test(v.trim())
        ? Number(v.replace(/,/g, ''))
        : `The number of ${what} "${v}" is unclear.`;
  // The report must be for the day being closed: one the parser read a different date from (or a range) is refused.
  if (input.dateRange)
    return {
      ok: false,
      message: `This report covers ${input.dateRange.from} to ${input.dateRange.to}. Export the day-end report for ${date} alone.`,
    };
  if (input.reportDate && input.reportDate !== date)
    return {
      ok: false,
      message: `This report is for ${input.reportDate}, not ${date}. Use it on that day, or export the right day.`,
    };
  const f = {
    gross: money(input.gross, 'gross sales', true),
    discounts: money(input.discounts, 'discounts'),
    cgst: money(input.cgst, 'CGST'),
    sgst: money(input.sgst, 'SGST'),
    vat: money(input.vat, 'VAT'),
    service: money(input.service, 'service charge'),
    card: money(input.card, 'card total'),
    cash: money(input.cash, 'cash total'),
    upi: money(input.upi, 'UPI total'),
    bank: money(input.transfer, 'bank transfer total'),
    guest_credit: money(input.guestCredit, 'guest credit'),
    covers: count(input.covers, 'covers'),
    bills: count(input.bills, 'bills'),
    swiggy: money(input.swiggy ?? '', 'Swiggy total'),
    zomato: money(input.zomato ?? '', 'Zomato total'),
    district: money(input.district ?? '', 'District total'),
  };
  const bad = Object.values(f).find((v) => typeof v === 'string');
  if (bad) return { ok: false, message: bad as string };
  // The report keeps all taxes in one figure and every non-card, non-cash payment in another, with the parts beside them.
  const n = (v: number | string | null) => (typeof v === 'number' ? v : 0);
  const { bank, ...rest } = f;
  const split = { ...rest, taxes: n(f.cgst) + n(f.sgst) + n(f.vat), transfer: n(f.upi) + n(bank) };
  // Gross is read either way (printed with or before tax) and saved in the including-tax form, with any round-off up to
  // the limit in force taken into sales; a report that fits neither is saved as typed and fails "Payments add up".
  const k = (v: number | string | null) => kobo(typeof v === 'number' ? v : 0);
  const read = readGross(
    {
      gross: k(f.gross),
      discounts: k(f.discounts),
      taxesAndService: k(split.taxes),
      service: k(f.service),
      card: k(f.card),
      cash: k(f.cash),
      transfer: k(split.transfer),
      guestCredit: k(f.guest_credit),
      swiggy: k(f.swiggy),
      zomato: k(f.zomato),
      district: k(f.district),
    },
    await activePolicy(who.outletId, date),
  );
  // The channels, when the report gives them: each channel's sales (and orders, if printed).
  const channels: Record<string, { sales: number; orders: number | null }> = {};
  for (const c of CHANNELS) {
    const x = input.channels?.[c];
    if (!x || (!x.sales.trim() && !x.orders.trim())) continue;
    const sales = money(x.sales, `${c.replace('_', '-')} sales`, true),
      orders = count(x.orders, `${c.replace('_', '-')} orders`);
    if (typeof sales === 'string') return { ok: false, message: sales };
    if (typeof orders === 'string') return { ok: false, message: orders };
    channels[c] = { sales, orders };
  }
  const extra = {
    channels: Object.keys(channels).length ? channels : null,
    replace_reason: input.replaceReason?.trim() || null,
  };
  const fields = {
    ...(read ? { ...split, gross: read.gross, gross_read: read.reading, round_off: read.roundOff } : split),
    ...extra,
  };
  const voids: { item: string; amount_kobo: number }[] = [];
  for (const v of input.voids) {
    if (!v.item.trim() && !v.amount.trim()) continue;
    const a = money(v.amount, `void amount for ${v.item || 'a void'}`, true);
    if (typeof a === 'string') return { ok: false, message: a };
    voids.push({ item: v.item.trim(), amount_kobo: a });
  }
  const raw = input.source !== 'typed' && input.raw.trim() ? input.raw : null;
  let stored: Awaited<ReturnType<typeof putDocument>> | null = null;
  if (emailId) {
    // The report that came by email: its file is already kept; it must be this outlet's, for this day, and not used yet.
    const [e] = await select<{ file: typeof stored }>(
      'service',
      `pos_emails?select=file&id=eq.${emailId}&outlet_id=eq.${who.outletId}&business_date=eq.${date}&used_at=is.null`,
    );
    if (!e)
      return {
        ok: false,
        message: 'That emailed report has already been used, or is for another day. Upload the report instead.',
      };
    stored = e.file;
  } else if (file && file.size) {
    try {
      stored = await putDocument(who.outletId, await file.arrayBuffer(), fileType(file));
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
  return act(async () => {
    await rpc('service', 'save_pos_report', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_date: date,
      p_source: emailId ? 'email' : stored ? 'upload' : input.source,
      p_raw: raw,
      p_sha256: raw ? await sha256Of(new TextEncoder().encode(raw.trim()).buffer as ArrayBuffer) : null,
      p_parser: raw
        ? input.parser && /^pos-generic@\d+(\+[a-z]+@\d+)?$/.test(input.parser)
          ? input.parser
          : POS_PARSER_VERSION
        : null,
      p_fields: fields,
      p_voids: voids,
      p_file: stored,
    });
    if (emailId) await rpc('service', 'use_pos_email', { p_email: emailId, p_by: who.personId });
  });
}

/**
 * A report saved before the tax split, split until the close: CGST, SGST, VAT and service charge must add up to what it
 * held as taxes, and the UPI fit inside its transfers. The database saves a split copy and the day uses it; nothing is
 * deleted. A floor outlet's report takes its split from the bills, so nothing is typed there.
 */
export async function splitReport(
  who: Who,
  date: string,
  input: { cgst: string; sgst: string; vat: string; service: string; upi: string } | null,
): Promise<ActResult> {
  let split: Record<string, number> | null = null;
  if (input) {
    split = {};
    for (const [key, label] of [
      ['cgst', 'CGST'],
      ['sgst', 'SGST'],
      ['vat', 'VAT'],
      ['service', 'service charge'],
      ['upi', 'UPI'],
    ] as const) {
      const v = input[key].trim();
      try {
        split[key] = v ? parseRupees(v) : 0;
      } catch {
        return { ok: false, message: `The ${label} "${v}" is unclear. Type it as printed, like 12,500.` };
      }
    }
  }
  return act(() =>
    rpc('service', 'split_pos_report', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_split: split ?? {},
    }),
  );
}

/** A floor outlet's report, built (or built again) from the day's paid bills; until the cash is counted. */
export const buildReport = (who: Who, date: string) =>
  act(() => rpc('service', 'build_tables_report', { p_outlet: who.outletId, p_date: date, p_by: who.personId }));

/** A void on the day's POS report, explained at the close. A floor void is explained (and approved) at the table. */
export const explainVoid = (who: Who, voidId: number, reason: string) =>
  reason.trim().length < 3
    ? Promise.resolve<ActResult>({ ok: false, message: 'Give the reason in a few words.' })
    : act(() => rpc('service', 'explain_void', { p_void: voidId, p_by: who.personId, p_reason: reason }));

export function recordSlip(who: Who, date: string, total: string): Promise<ActResult> {
  let k: number;
  try {
    k = parseRupees(total);
  } catch {
    return Promise.resolve({ ok: false, message: `The slip total "${total}" is unclear. Type it as printed.` });
  }
  return act(() =>
    rpc('service', 'record_slip', { p_outlet: who.outletId, p_date: date, p_by: who.personId, p_total: k }),
  );
}

export function recordBanking(who: Who, date: string, amount: string, reference: string): Promise<ActResult> {
  let k = 0;
  if (amount.trim()) {
    try {
      k = parseRupees(amount);
    } catch {
      return Promise.resolve({ ok: false, message: `The amount "${amount}" is unclear.` });
    }
  }
  return act(() =>
    rpc('service', 'record_banking', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_amount: k,
      p_reference: reference,
    }),
  );
}

export type CountResult = { ok: true; expected: number; difference: number } | { ok: false; message: string };
export async function countCash(who: Who, date: string, counted: string): Promise<CountResult> {
  let k: number;
  try {
    k = parseRupees(counted);
  } catch {
    return { ok: false, message: `"${counted}" is unclear. Type the cash you counted, like 4,12,500.` };
  }
  try {
    const r = await rpc<{ expected: number; difference: number }>('service', 'record_cash_count', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_counted: k,
    });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export const explainCash = (who: Who, date: string, note: string) =>
  act(() => rpc('service', 'explain_cash', { p_outlet: who.outletId, p_date: date, p_by: who.personId, p_note: note }));
export const approveCash = (who: Who, date: string) =>
  act(() => rpc('service', 'approve_cash', { p_outlet: who.outletId, p_date: date, p_by: who.personId }));

const wire = (e: {
  memo: string;
  ruleVersion: string;
  lines: { account: string; debit: number; credit: number; supplierId?: string }[];
}) => ({
  memo: e.memo,
  rule_version: e.ruleVersion,
  lines: e.lines.map((l) => ({
    account: l.account,
    debit: l.debit,
    credit: l.credit,
    ...(l.supplierId ? { supplier: l.supplierId } : {}),
  })),
});

/** Builds the day's entries from what was recorded and asks the database to close: it checks every gate again first. */
export async function closeDay(who: Who, date: string, floor = false): Promise<ActResult> {
  const [close] = await select<DayClose>(
    'service',
    `day_closes?select=${CLOSE_SELECT}&outlet_id=eq.${who.outletId}&business_date=eq.${date}`,
  );
  if (!close?.report_id)
    return { ok: false, message: floor ? 'Build the report from the bills first.' : 'Enter the sales report first.' };
  if (close.counted_kobo === null) return { ok: false, message: 'Count the cash first.' };
  const [r] = await select<PosReport>('service', `pos_reports?select=${REPORT_SELECT}&id=eq.${close.report_id}`);
  const base = { outletId: who.outletId, businessDate: date };
  // A day with no sales (every figure on the report 0: a quiet night, or a floor day with no paid bills) posts no sales
  // entry; the banking, any cash difference and the close still go through.
  const quiet = [
    r!.gross_kobo,
    r!.discounts_kobo,
    r!.taxes_kobo,
    r!.service_charge_kobo ?? 0,
    r!.tips_kobo ?? 0,
    r!.card_kobo,
    r!.cash_kobo,
    r!.transfer_kobo,
    r!.guest_credit_kobo,
    r!.swiggy_kobo ?? 0,
    r!.zomato_kobo ?? 0,
    r!.district_kobo ?? 0,
  ].every((x) => Number(x) === 0);
  if (!reportSplit(r!)) return { ok: false, message: 'Split the taxes and UPI on the report first.' };
  const opt = (v: number | null) => (v === null ? undefined : kobo(v));
  let sales: ReturnType<typeof salesDay> | null = null;
  if (!quiet)
    try {
      // Each tax to its own account, the service charge to 4100, the tips (a floor outlet's) to 2400, and UPI to UPI
      // clearing (1015) until its settlement; bank transfers to the bank.
      sales = salesDay({
        ...base,
        idempotencyKey: `sales:${who.outletId}:${date}`,
        gross: kobo(r!.gross_kobo),
        discounts: kobo(r!.discounts_kobo),
        taxesAndService: kobo(r!.taxes_kobo),
        card: kobo(r!.card_kobo),
        cash: kobo(r!.cash_kobo),
        transfer: kobo(r!.transfer_kobo),
        guestCredit: kobo(r!.guest_credit_kobo),
        service: kobo(r!.service_charge_kobo ?? 0),
        tips: kobo(r!.tips_kobo ?? 0),
        cgst: opt(r!.cgst_kobo),
        sgst: opt(r!.sgst_kobo),
        vat: opt(r!.vat_kobo),
        upi: opt(r!.upi_kobo),
        // What each platform owes for the day waits in its receivable until its payout.
        swiggy: kobo(r!.swiggy_kobo ?? 0),
        zomato: kobo(r!.zomato_kobo ?? 0),
        district: kobo(r!.district_kobo ?? 0),
      });
    } catch (e) {
      return {
        ok: false,
        message: `${(e as Error).message}. ${r!.source === 'tables' ? 'Build the report again' : 'Fix the sales report'}.`,
      };
    }
  const bank =
    close.banked_kobo > 0
      ? banking({
          ...base,
          idempotencyKey: `banking:${who.outletId}:${date}`,
          amount: kobo(close.banked_kobo),
          reference: close.bank_reference ?? 'deposit',
        })
      : null;
  // What should be in the cash counter once the sales and the banking post: the same figure the database works out.
  const expected = await rpc<number>('service', 'expected_cash', { p_outlet: who.outletId, p_date: date });
  const cash = cashCount({
    ...base,
    idempotencyKey: `cash:${who.outletId}:${date}`,
    expected: kobo(expected),
    counted: kobo(close.counted_kobo),
  });
  return act(() =>
    rpc('service', 'close_business_day', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_sales_entry: sales ? wire(sales) : null,
      p_banking_entry: bank ? wire(bank) : null,
      p_cash_entry: cash ? wire(cash) : null,
    }),
  );
}

// ---------------------------------------------------------------- after the close

/**
 * The tips a floor outlet owes its staff: account 2400's balance (each closed day's tips, less those paid out). Summed
 * with the service key: a payout is an adjustment entry, which the GM's row-level security doesn't show, so the GM's own
 * read would leave payouts out. Only the total leaves this function; callers are the outlet's GM or owner (Close).
 */
export async function tipsOwed(_personId: string, outletId: string): Promise<number> {
  const rows = await select<{ debit_kobo: number; credit_kobo: number }>(
    'service',
    `journal_lines?select=debit_kobo,credit_kobo,journal_entries!inner(outlet_id)&account_code=eq.2400&journal_entries.outlet_id=eq.${outletId}`,
  );
  return rows.reduce((t, l) => t + l.credit_kobo - l.debit_kobo, 0);
}

/**
 * Tips paid to staff from the cash counter, today: the database refuses more than is owed. The key is the form's own, so the
 * same payout sent twice (a retry after a lost answer) is recorded once.
 */
export function payTips(who: Who, amount: string, note: string, key: string): Promise<ActResult> {
  let k: number;
  try {
    k = parseRupees(amount);
  } catch {
    return Promise.resolve({ ok: false, message: `The amount "${amount}" is unclear. Type it like 1,500.` });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key))
    return Promise.resolve({ ok: false, message: 'Open the form again.' });
  return act(() =>
    rpc('service', 'pay_out_tips', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_date: today(),
      p_amount_kobo: k,
      p_note: note,
      p_key: key,
    }),
  );
}

/**
 * A closed day with money still to arrive: its card and UPI sales not yet cleared by a settlement (in full, or the
 * rest after a settlement batch cleared part: card_part, upi_part). A day closed before the split posted its UPI
 * straight to the bank, so none waits for it.
 */
export interface Unsettled {
  business_date: string;
  card_kobo: number;
  upi_kobo: number;
  closed_at: string;
  card_open: boolean;
  card_part: boolean;
  upi_part: boolean;
}
/** Closed days whose card or UPI sales still wait for their settlement. */
export async function unsettledDays(_personId: string, outletId: string): Promise<Unsettled[]> {
  const rows = await rpc<
    {
      business_date: string;
      closed_at: string;
      card_open: number;
      upi_open: number;
      card_part: boolean;
      upi_part: boolean;
    }[]
  >('service', 'money_to_arrive', { p_outlet: outletId });
  return rows.map((r) => ({
    business_date: r.business_date,
    closed_at: r.closed_at,
    card_open: r.card_open > 0,
    card_kobo: r.card_open,
    upi_kobo: r.upi_open,
    card_part: r.card_part,
    upi_part: r.upi_part,
  }));
}

/**
 * Days up to yesterday (within the last `back` days, from the outlet's first report) with no sales report saved: a
 * day the POS sent nothing for, or the GM never entered.
 */
export async function daysWithoutReport(personId: string, outletId: string, back = 31): Promise<string[]> {
  const to = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (back - 1) * 86_400_000).toISOString().slice(0, 10);
  const [first] = await select<{ business_date: string }>(
    { personId },
    `pos_reports?select=business_date&outlet_id=eq.${outletId}&order=business_date&limit=1`,
  );
  if (!first) return [];
  const have = await select<{ business_date: string }>(
    { personId },
    `day_closes?select=business_date&outlet_id=eq.${outletId}&report_id=not.is.null&business_date=gte.${from}&business_date=lte.${to}`,
  );
  return missingDays(
    first.business_date > from ? first.business_date : from,
    to,
    have.map((h) => h.business_date),
  );
}

export async function settle(
  who: Who,
  date: string,
  received: string,
  fees: string,
  reference: string,
): Promise<ActResult> {
  const [day] = await unsettledDays(who.personId, who.outletId).then((d) =>
    d.filter((x) => x.business_date === date && x.card_open),
  );
  if (!day) return { ok: false, message: 'That day isn’t waiting for a card settlement.' };
  if (day.card_part)
    return { ok: false, message: 'A settlement already cleared part of this day. Record the rest as a settlement.' };
  let rec: Kobo, fee: Kobo;
  try {
    rec = parseRupees(received);
    fee = fees.trim() ? parseRupees(fees) : kobo(day.card_kobo - rec);
  } catch {
    return { ok: false, message: 'Type the amounts as on the settlement, like 23,97,950.' };
  }
  if (rec + fee !== day.card_kobo) return { ok: false, message: `Received plus fees must equal the day’s card sales.` };
  const e = settlement({
    outletId: who.outletId,
    businessDate: date,
    idempotencyKey: `settle:${who.outletId}:${date}`,
    cardSales: kobo(day.card_kobo),
    received: rec,
    fees: fee,
    reference: reference.trim() || '-',
  });
  return act(() =>
    rpc('service', 'submit_settlement', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_received: rec,
      p_fees: fee,
      p_reference: reference,
      p_entry: wire(e),
    }),
  );
}

/**
 * A day's UPI money arriving in the bank, less any fees (none when a QR pays the bank directly): received plus fees
 * equal the day's UPI sales. Fees left blank are what is missing.
 */
export async function settleUpi(
  who: Who,
  date: string,
  received: string,
  fees: string,
  reference: string,
): Promise<ActResult> {
  const [day] = await unsettledDays(who.personId, who.outletId).then((d) =>
    d.filter((x) => x.business_date === date && x.upi_kobo > 0),
  );
  if (!day) return { ok: false, message: 'That day has no UPI waiting for a settlement.' };
  if (day.upi_part)
    return {
      ok: false,
      message: 'A settlement already cleared part of this day’s UPI. Record the rest as a settlement.',
    };
  let rec: Kobo, fee: Kobo;
  try {
    rec = parseRupees(received);
    fee = fees.trim() ? parseRupees(fees) : kobo(day.upi_kobo - rec);
  } catch {
    return { ok: false, message: 'Type the amounts as on the bank statement, like 1,24,500.' };
  }
  if (rec < 0 || fee < 0 || rec + fee !== day.upi_kobo)
    return { ok: false, message: 'Received plus fees must equal the day’s UPI sales.' };
  let e: ReturnType<typeof upiSettlement>;
  try {
    e = upiSettlement({
      outletId: who.outletId,
      businessDate: date,
      idempotencyKey: `settle-upi:${who.outletId}:${date}`,
      upiSales: kobo(day.upi_kobo),
      received: rec,
      fees: fee,
      reference: reference.trim() || '-',
    });
  } catch (x) {
    return { ok: false, message: (x as Error).message };
  }
  return act(() =>
    rpc('service', 'submit_upi_settlement', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_received: rec,
      p_fees: fee,
      p_reference: reference,
      p_entry: wire(e),
    }),
  );
}

/** Tonight's numbers for a closed day, and how many days in a row closed clean. */
export async function dayNumbers(personId: string, outletId: string, date: string) {
  const who = { personId };
  const [closes, [report]] = await Promise.all([
    select<DayClose>(
      who,
      `day_closes?select=${CLOSE_SELECT}&outlet_id=eq.${outletId}&closed_at=not.is.null&business_date=lte.${date}&order=business_date.desc&limit=60`,
    ),
    select<PosReport>(
      who,
      `pos_reports?select=${REPORT_SELECT}&outlet_id=eq.${outletId}&business_date=eq.${date}&order=id.desc&limit=1`,
    ),
  ]);
  const close = closes.find((c) => c.business_date === date) ?? null;
  let streak = 0;
  for (const c of closes) {
    if (c.clean) streak++;
    else break;
  }
  return { close, report: close ? (report ?? null) : null, cleanStreak: streak, closedDays: closes.length };
}

export const closeDateFor = (asked: string | undefined) =>
  asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today() ? asked : today();

/** The owner or the GM sets the day lock: by the clock at a time (HH:MM), or by hand. It applies from today's business day. */
export const setDayLock = (who: Who, auto: boolean, time: string): Promise<ActResult> =>
  act(() => rpc('service', 'set_day_lock', { p_outlet: who.outletId, p_by: who.personId, p_auto: auto, p_time: time }));

/** The owner or the GM locks a finished day by hand. */
export const lockDay = (who: Who, date: string): Promise<ActResult> =>
  act(() => rpc('service', 'lock_business_day', { p_outlet: who.outletId, p_date: date, p_by: who.personId }));

/** The owner reopens a locked day with a written reason; it relocks at the outlet's next lock time by itself. */
export async function unlockDay(who: Who, date: string, reason: string): Promise<ActResult> {
  if (reason.trim().length < 5) return { ok: false, message: 'Say why the day is being reopened.' };
  return act(() =>
    rpc('service', 'unlock_business_day', {
      p_outlet: who.outletId,
      p_date: date,
      p_by: who.personId,
      p_reason: reason,
    }),
  );
}
