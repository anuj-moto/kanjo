import { type CostHead, type Kobo, type PaidBy, COST_HEADS, cost, parseCostLine, parseRupees, plainRupees } from '@ki/core';
import { classifyCost, readerEnabled } from '@ki/reader';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { tillShort } from './payments';

// Costs typed as one line. Code reads the amount and how it was paid and proposes a head from the words; Claude may
// propose one too. The owner's post at once; the GM's and the accountant's wait for them.

type Who = { personId: string; outletId: string };
const message = (e: unknown) => (e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.');
export type ActResult = { ok: true; status?: string } | { ok: false; message: string; till?: true };
const failed = (e: unknown): ActResult => ({ ok: false, message: message(e), ...(tillShort(e) ? { till: true as const } : {}) });

export interface CostRow {
  id: number; business_date: string; line: string; what: string; amount_kobo: number; head: CostHead; head_source: 'words' | 'claude' | 'person';
  paid_by: PaidBy; status: 'proposed' | 'posted' | 'rejected'; proposed_by: string; created_at: string; decided_by: string | null; note: string | null;
  self_approved: boolean; entry_id: number | null;
}
export const headName = (code: string) => COST_HEADS.find((h) => h.code === code)?.name ?? code;

export const listCosts = (personId: string, outletId: string) =>
  select<CostRow>({ personId }, `costs?select=id,business_date,line,what,amount_kobo,head,head_source,paid_by,status,proposed_by,created_at,decided_by,note,self_approved,entry_id&outlet_id=eq.${outletId}&order=created_at.desc&limit=100`);

export interface Preview { what: string; amount: string; head: CostHead | null; headSource: 'words' | 'claude' | null; paidBy: PaidBy | null; problem: string | null }
/** Reads the line: code finds the figures; the head comes from the words, or from Claude when the words don't settle it. */
export async function previewCost(line: string): Promise<Preview> {
  const p = parseCostLine(line);
  let head = p.head, headSource: Preview['headSource'] = p.head ? 'words' : null;
  if (!head && readerEnabled() && line.trim()) {
    try { const c = await classifyCost(line); if (c.head) { head = c.head; headSource = 'claude'; } } catch { /* the person picks the head */ }
  }
  return { what: p.what, amount: p.amount === null ? '' : plainRupees(p.amount), head, headSource, paidBy: p.paidBy, problem: p.problem };
}

export interface CostInput { line: string; what: string; amount: string; head: string; headSource: 'words' | 'claude' | 'person'; paidBy: string; tillNote?: string }
const wire = (e: ReturnType<typeof cost>) => ({ memo: e.memo, rule_version: e.ruleVersion, lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })) });

export async function submitCost(who: Who, input: CostInput): Promise<ActResult> {
  if (input.what.trim().length < 2) return { ok: false, message: 'Say what the cost was for.' };
  if (!COST_HEADS.some((h) => h.code === input.head)) return { ok: false, message: 'Pick the kind of cost.' };
  if (!['bank', 'cash', 'accrued'].includes(input.paidBy)) return { ok: false, message: 'Say how it was paid: bank, cash, or still owed.' };
  let amount: Kobo;
  try { amount = parseRupees(input.amount); } catch { return { ok: false, message: `The amount "${input.amount}" is unclear. Type it like 4,80,000.` }; }
  // The entry is built now for the owner's cost; for anyone else's it is built when the owner approves.
  const e = cost({ outletId: who.outletId, businessDate: today(), idempotencyKey: 'cost:new', head: input.head as CostHead, what: input.what.trim(), amount, paidBy: input.paidBy as PaidBy });
  try {
    const r = await rpc<{ status: string }>('service', 'submit_cost', {
      p_outlet: who.outletId, p_by: who.personId, p_line: input.line || input.what, p_what: input.what, p_amount: amount, p_head: input.head,
      p_head_source: input.headSource, p_paid_by: input.paidBy, p_entry: wire(e), p_till_note: input.paidBy === 'cash' ? input.tillNote?.trim() || null : null,
    });
    return { ok: true, status: r.status };
  } catch (err) { return failed(err); }
}

export async function decideCost(who: Who, id: number, approve: boolean, note: string, head: string | null): Promise<ActResult> {
  const [c] = await select<CostRow>('service', `costs?select=id,what,amount_kobo,head,paid_by,status&id=eq.${id}&outlet_id=eq.${who.outletId}`);
  if (!c) return { ok: false, message: 'No such cost here.' };
  const useHead = (head && COST_HEADS.some((h) => h.code === head) ? head : c.head) as CostHead;
  const e = approve ? cost({ outletId: who.outletId, businessDate: today(), idempotencyKey: `cost:${id}`, head: useHead, what: c.what, amount: c.amount_kobo as Kobo, paidBy: c.paid_by }) : null;
  try {
    const r = await rpc<{ status: string }>('service', 'decide_cost', { p_cost: id, p_by: who.personId, p_approve: approve, p_note: note.trim() || null, p_head: useHead, p_entry: e ? wire(e) : null });
    return { ok: true, status: r.status };
  } catch (err) { return failed(err); }
}
