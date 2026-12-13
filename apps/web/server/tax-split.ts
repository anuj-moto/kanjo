import { parsePosText, parseRupees } from '@kanjo/core';
import { DbError, rpc, select } from './db';
import type { TablesDay } from './close';

// The taxes posted before the split. Days closed before it put every tax (and a POS outlet's service charge) in 2300;
// those days stay sealed as they are. What they left there is moved once, by an adjustment the accountant proposes
// and the owner approves: Dr 2300, Cr CGST 2310, SGST 2320, VAT 2330 and service charge 4100. The server drafts each
// day from what it already holds (the stored report text re-read by today's parser, or a floor day's bills); a draft
// is used only when its parts add up exactly to what the day put in 2300. Every other day is typed by the accountant.

type Who = { personId: string; outletId: string };
export type ActResult = { ok: true; note?: string } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

export interface LegacyDay {
  date: string;
  moved: number;
  /** The drafted split, or null when the day has to be typed (why says what was missing). */
  split: { cgst: number; sgst: number; vat: number; service: number; source: 'reread' | 'tables' } | null;
  why: string | null;
}
export interface LegacyDraft {
  held: number; // what 2300 holds now
  proposed: number; // already in a correction waiting for the owner
  other: number; // put in 2300 by anything but a day's sales (listed, never split)
  days: LegacyDay[]; // the days still to move, oldest first
}

type Line = {
  credit_kobo: number;
  debit_kobo: number;
  journal_entries: { id: number; business_date: string; idempotency_key: string | null; entry_type: string };
};

/**
 * The draft of the correction for one outlet. Read with the service key: callers are the outlet's owner or accountant
 * (Reconcile checks the role), and only figures leave this function.
 */
export async function legacyTaxDraft(outletId: string, floor: boolean): Promise<LegacyDraft> {
  const [lines, splits] = await Promise.all([
    select<Line>(
      'service',
      `journal_lines?select=credit_kobo,debit_kobo,journal_entries!inner(id,business_date,idempotency_key,entry_type,outlet_id)&account_code=eq.2300&journal_entries.outlet_id=eq.${outletId}`,
    ),
    select<{ business_date: string; moved_kobo: number; adjustment_requests: { status: string } | null }>(
      'service',
      `legacy_tax_splits?select=business_date,moved_kobo,adjustment_requests(status)&outlet_id=eq.${outletId}`,
    ),
  ]);
  const held = lines.reduce((t, l) => t + l.credit_kobo - l.debit_kobo, 0);
  const taken = new Set(
    splits
      .filter((s) => s.adjustment_requests?.status === 'proposed' || s.adjustment_requests?.status === 'posted')
      .map((s) => s.business_date),
  );
  const proposed = splits
    .filter((s) => s.adjustment_requests?.status === 'proposed')
    .reduce((t, s) => t + s.moved_kobo, 0);
  const byDay = new Map<string, number>();
  let other = 0;
  for (const l of lines) {
    const e = l.journal_entries;
    if (e.entry_type === 'sales' && e.idempotency_key === `sales:${outletId}:${e.business_date}`)
      byDay.set(e.business_date, (byDay.get(e.business_date) ?? 0) + l.credit_kobo - l.debit_kobo);
    else if (e.entry_type !== 'adjustment') other += l.credit_kobo - l.debit_kobo;
  }
  const dates = [...byDay]
    .filter(([d, k]) => k > 0 && !taken.has(d))
    .map(([d]) => d)
    .sort();
  if (!dates.length) return { held, proposed, other, days: [] };
  const closes = await select<{
    business_date: string;
    pos_reports: { source: string; raw_text: string | null } | null;
  }>(
    'service',
    `day_closes?select=business_date,pos_reports(source,raw_text)&outlet_id=eq.${outletId}&business_date=in.(${dates.join(',')})`,
  );
  const report = new Map(closes.map((c) => [c.business_date, c.pos_reports]));
  const days: LegacyDay[] = [];
  for (const date of dates) {
    const moved = byDay.get(date)!;
    const r = report.get(date);
    if (r?.source === 'tables') {
      // A floor day: its bills can't change after its count, so its GST is read from them again. Its service charge
      // already went to 4100.
      const t = floor
        ? await rpc<TablesDay>('service', 'tables_day_summary', { p_outlet: outletId, p_date: date }).catch(() => null)
        : null;
      days.push(
        t && t.cgst + t.sgst === moved
          ? { date, moved, split: { cgst: t.cgst, sgst: t.sgst, vat: 0, service: 0, source: 'tables' }, why: null }
          : {
              date,
              moved,
              split: null,
              why: 'The bills no longer add up to what was posted. Type it from the day’s report.',
            },
      );
      continue;
    }
    if (!r?.raw_text?.trim()) {
      days.push({
        date,
        moved,
        split: null,
        why: r ? 'Typed or scanned: there is no report text to read again.' : 'No report is kept for this day.',
      });
      continue;
    }
    const f = parsePosText(r.raw_text).fields;
    const parts = { cgst: f.cgst ?? 0, sgst: f.sgst ?? 0, vat: f.vat ?? 0, service: f.service ?? 0 };
    const sum = parts.cgst + parts.sgst + parts.vat + parts.service;
    days.push(
      sum === moved && sum > 0
        ? { date, moved, split: { ...parts, source: 'reread' }, why: null }
        : {
            date,
            moved,
            split: null,
            why:
              f.taxesAndService === null && f.service === null
                ? 'The report prints a tax line that isn’t named (or IGST). Type its parts.'
                : 'Read again, its parts don’t add up to what was posted. Type them from the printout.',
          },
    );
  }
  return { held, proposed, other, days };
}

export interface TypedDay {
  date: string;
  cgst: string;
  sgst: string;
  vat: string;
  service: string;
}

/**
 * The accountant proposes the correction: the drafted days as drafted, and the typed ones as typed. The database
 * checks each day against what its sales entry put in 2300, and the total against what 2300 still holds.
 */
export async function proposeTaxCorrection(who: Who, floor: boolean, typed: TypedDay[]): Promise<ActResult> {
  const draft = await legacyTaxDraft(who.outletId, floor);
  const days: Record<string, unknown>[] = [];
  for (const d of draft.days) {
    if (d.split) {
      days.push({
        date: d.date,
        cgst: d.split.cgst,
        sgst: d.split.sgst,
        vat: d.split.vat,
        service: d.split.service,
        source: d.split.source,
      });
      continue;
    }
    const t = typed.find((x) => x.date === d.date);
    if (!t || ![t.cgst, t.sgst, t.vat, t.service].some((v) => v.trim())) continue; // left for later
    const parts: Record<string, number> = {};
    for (const k of ['cgst', 'sgst', 'vat', 'service'] as const) {
      try {
        parts[k] = t[k].trim() ? parseRupees(t[k]) : 0;
      } catch {
        return {
          ok: false,
          message: `The ${k === 'service' ? 'service charge' : k.toUpperCase()} for ${d.date} "${t[k]}" is unclear.`,
        };
      }
    }
    days.push({ date: d.date, ...parts, source: 'typed' });
  }
  if (!days.length) return { ok: false, message: 'Type the split for at least one day.' };
  try {
    const r = await rpc<{ days: number }>('service', 'propose_tax_reclass', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_days: days,
    });
    return {
      ok: true,
      note: `Correction proposed for ${r.days} ${r.days === 1 ? 'day' : 'days'}. The owner approves it in Adjustments.`,
    };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
