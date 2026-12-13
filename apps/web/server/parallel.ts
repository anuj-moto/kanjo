import { type Replay, cleanStreak, parseOldSheet, replaySheet, totalsByDay } from '@kanjo/core';
import { knownSuppliers } from './bills';
import { DbError, rpc, select } from './db';
import { sha256Of } from './storage';

// The parallel run: the old purchases sheet beside the app's books, day by day, until enough days in a row agree for
// the accountant to sign off and the sheet to stop.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
export const NEEDED_CLEAN_DAYS = 30;

export interface CompareRow {
  day: string;
  sheet_credit_kobo: number;
  sheet_cash_kobo: number;
  app_credit_kobo: number;
  app_cash_kobo: number;
  clean: boolean;
  explanation: string | null;
}

export async function parallelView(personId: string, outletId: string) {
  const who = { personId };
  const [rows, signoffs, sheets] = await Promise.all([
    select<CompareRow>(
      who,
      `parallel_compare?select=day,sheet_credit_kobo,sheet_cash_kobo,app_credit_kobo,app_cash_kobo,clean,explanation&outlet_id=eq.${outletId}&order=day.desc&limit=120`,
    ),
    select<{ clean_days: number; through_day: string; signed_by: string; signed_at: string }>(
      who,
      `parallel_signoffs?select=clean_days,through_day,signed_by,signed_at&outlet_id=eq.${outletId}&order=signed_at.desc&limit=1`,
    ),
    select<{ month: string; lines: number; entered_at: string }>(
      who,
      `parallel_sheets?select=month,lines,entered_at&outlet_id=eq.${outletId}&order=entered_at.desc&limit=6`,
    ),
  ]);
  return { rows, streak: cleanStreak(rows), signoff: signoffs[0] ?? null, sheets };
}

export type PasteResult =
  { ok: true; days: number; problems: string[]; unread: number } | { ok: false; message: string; problems?: string[] };

/** Saves the sheet's day totals; the comparison with the books is worked out live, so later bills show at once. */
export async function pasteSheet(who: Who, month: string, csv: string): Promise<PasteResult> {
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false, message: 'Pick the month the sheet is for.' };
  const s = parseOldSheet(csv);
  if (!s.lines.length)
    return {
      ok: false,
      message: 'No row could be read. Paste the sheet with its DAY, DESCRIPTION, AMOUNT, REMARKS columns.',
      problems: s.problems,
    };
  if (s.problems.some((p) => p.includes('can’t be told apart')))
    return { ok: false, message: s.problems[0]!, problems: s.problems };
  const days = [...totalsByDay(s.lines)].map(([day, t]) => ({ day, credit_kobo: t.credit, cash_kobo: t.cash }));
  try {
    const n = await rpc<number>('service', 'save_parallel_sheet', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_month: `${month}-01`,
      p_csv: csv,
      p_sha256: await sha256Of(new TextEncoder().encode(csv.trim()).buffer as ArrayBuffer),
      p_lines: s.lines.length,
      p_days: days,
    });
    return { ok: true, days: n, problems: s.problems, unread: s.unread.length };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export type ReplayResult =
  | ({ ok: true } & Replay & {
        problems: string[];
        unread: string[];
        sheet: { credit: number | null; cash: number | null; purchase: number | null };
      })
  | { ok: false; message: string };
/** Runs the sheet through the posting rules in memory. Nothing is saved. */
export async function replay(outletId: string, csv: string): Promise<ReplayResult> {
  const s = parseOldSheet(csv);
  if (!s.lines.length) return { ok: false, message: s.problems[0] ?? 'No row could be read.' };
  return {
    ok: true,
    ...replaySheet(s, await knownSuppliers(outletId), outletId),
    problems: s.problems,
    unread: s.unread,
    sheet: s.totals,
  };
}

export type ActResult = { ok: true } | { ok: false; message: string };
export const explainDay = (who: Who, day: string, note: string) =>
  rpc('service', 'explain_parallel_day', { p_outlet: who.outletId, p_day: day, p_by: who.personId, p_note: note }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );
export const signRun = (who: Who, note: string) =>
  rpc('service', 'sign_parallel_run', {
    p_outlet: who.outletId,
    p_by: who.personId,
    p_needed: NEEDED_CLEAN_DAYS,
    p_note: note || null,
  }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );
