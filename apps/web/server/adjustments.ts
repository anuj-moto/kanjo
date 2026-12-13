import { ACCOUNTS, NEEDS_SUPPLIER, type AccountCode, parseRupees } from '@kanjo/core';
import { DbError, rpc, select } from './db';

// Adjustments: a correcting entry the accountant proposes with a reason and the owner approves. The owner's own post at once,
// marked for the month-end list. The journal itself is never edited.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
export type ActResult = { ok: true } | { ok: false; message: string };

export interface AdjustmentRow {
  id: number;
  reason: string;
  business_date: string | null;
  lines: { account: string; debit?: number; credit?: number; supplier?: string }[] | null;
  status: 'proposed' | 'posted' | 'rejected';
  proposed_by: string;
  created_at: string;
  approved_by: string | null;
  approved_at: string | null;
  decision_note: string | null;
  self_approved: boolean;
  entry_id: number | null;
}
export const listAdjustments = (personId: string, outletId: string) =>
  select<AdjustmentRow>(
    { personId },
    `adjustment_requests?select=id,reason,business_date,lines,status,proposed_by,created_at,approved_by,approved_at,decision_note,self_approved,entry_id&outlet_id=eq.${outletId}&order=created_at.desc&limit=50`,
  );

export interface LineInput {
  account: string;
  supplierId: string;
  debit: string;
  credit: string;
}
export async function proposeAdjustment(who: Who, reason: string, rows: LineInput[]): Promise<ActResult> {
  const lines: { account: string; debit: number; credit: number; supplier?: string }[] = [];
  for (const [i, r] of rows.entries()) {
    if (!r.account && !r.debit.trim() && !r.credit.trim()) continue;
    if (!(r.account in ACCOUNTS)) return { ok: false, message: `Line ${i + 1}: pick the account.` };
    let debit = 0,
      credit = 0;
    try {
      debit = r.debit.trim() ? parseRupees(r.debit) : 0;
      credit = r.credit.trim() ? parseRupees(r.credit) : 0;
    } catch {
      return { ok: false, message: `Line ${i + 1}: an amount is unclear. Type it like 12,500.` };
    }
    if (debit > 0 === credit > 0)
      return { ok: false, message: `Line ${i + 1}: put the amount in either debit or credit.` };
    const needs = NEEDS_SUPPLIER.has(r.account as AccountCode);
    if (needs && !r.supplierId)
      return { ok: false, message: `Line ${i + 1}: account ${r.account} needs the supplier.` };
    lines.push({ account: r.account, debit, credit, ...(needs ? { supplier: r.supplierId } : {}) });
  }
  const dr = lines.reduce((t, l) => t + l.debit, 0),
    cr = lines.reduce((t, l) => t + l.credit, 0);
  if (lines.length < 2) return { ok: false, message: 'An adjustment needs at least two lines.' };
  if (dr !== cr) return { ok: false, message: 'Debits and credits must be equal.' };
  try {
    await rpc('service', 'propose_adjustment', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_reason: reason,
      p_lines: lines,
      p_memo: null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function decideAdjustment(who: Who, id: number, approve: boolean, note: string): Promise<ActResult> {
  try {
    await rpc('service', 'decide_adjustment', {
      p_adjustment: id,
      p_by: who.personId,
      p_approve: approve,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
