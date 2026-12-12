import {
  type CostHead,
  type CostPaidBy,
  type Kobo,
  type PaidBy,
  COST_HEADS,
  cost,
  parseCostLine,
  parseRupees,
  plainRupees,
  staffRepayment,
} from '@kanjo/core';
import { classifyCost, readerEnabled } from '@kanjo/reader';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { tillShort } from './payments';
import { PHOTO_TYPES, putEvidence } from './storage';

// Costs typed as one line, staff spends handed in with a photo, and what an approved request actually cost. Code reads
// the amount and how it was paid and proposes a head from the words; Claude may propose one too. The owner's post at
// once; the rest wait for whoever decides them (the GM below the major amount, else the owner).

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
export type ActResult = { ok: true; status?: string } | { ok: false; message: string; till?: true };
const failed = (e: unknown): ActResult => ({
  ok: false,
  message: message(e),
  ...(tillShort(e) ? { till: true as const } : {}),
});

export type CostSource = 'typed' | 'staff' | 'request';
export interface CostRow {
  id: number;
  business_date: string;
  line: string;
  what: string;
  amount_kobo: number;
  head: CostHead;
  head_source: 'words' | 'claude' | 'person';
  paid_by: CostPaidBy;
  status: 'proposed' | 'posted' | 'rejected';
  proposed_by: string;
  created_at: string;
  decided_by: string | null;
  note: string | null;
  self_approved: boolean;
  entry_id: number | null;
  source: CostSource;
  owed_to: string | null;
  request_id: number | null;
  spent_on: string | null;
  waits_for: 'gm' | 'owner';
  forwarded_by: string | null;
  looks_like: number | null;
}
export const headName = (code: string) => COST_HEADS.find((h) => h.code === code)?.name ?? code;
const C_SELECT =
  'id,business_date,line,what,amount_kobo,head,head_source,paid_by,status,proposed_by,created_at,decided_by,note,self_approved,entry_id,source,owed_to,request_id,spent_on,waits_for,forwarded_by,looks_like';

/** The costs this person may see at the outlet (row-level security: the owner and the accountant all; the GM staff spends and request costs). */
export const listCosts = (personId: string, outletId: string) =>
  select<CostRow>({ personId }, `costs?select=${C_SELECT}&outlet_id=eq.${outletId}&order=created_at.desc&limit=100`);

/** This person's own spends (handed in, or owed to them), newest first. */
export const mySpends = (personId: string, outletId: string) =>
  select<CostRow>(
    { personId },
    `costs?select=${C_SELECT}&outlet_id=eq.${outletId}&or=(and(source.eq.staff,proposed_by.eq.${personId}),owed_to.eq.${personId})&order=created_at.desc&limit=100`,
  );

export interface Repayment {
  id: number;
  cost_id: number;
  person_id: string;
  amount_kobo: number;
  paid_from: 'cash' | 'bank';
  paid_by: string;
  created_at: string;
}
export const repayments = (personId: string, outletId: string) =>
  select<Repayment>(
    { personId },
    `staff_repayments?select=id,cost_id,person_id,amount_kobo,paid_from,paid_by,created_at&outlet_id=eq.${outletId}&order=created_at.desc&limit=200`,
  );

/** The photo behind each cost, by cost (what the person may see). */
export async function costPhotos(personId: string, ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await select<{ id: number; cost_id: number }>(
    { personId },
    `evidence?select=id,cost_id&cost_id=in.(${ids.join(',')})`,
  );
  return new Map(rows.map((r) => [r.cost_id, r.id]));
}

/** True when the outlet has no GM holding a live place, so what is meant for the GM waits for the owner. */
export async function ownerIsApprover(outletId: string): Promise<boolean> {
  const a = await rpc<string[]>('service', 'approvers', { p_outlet: outletId });
  return a.includes('owner');
}

export interface Preview {
  what: string;
  amount: string;
  head: CostHead | null;
  headSource: 'words' | 'claude' | null;
  paidBy: PaidBy | null;
  problem: string | null;
}
/** Reads the line: code finds the figures; the head comes from the words, or from Claude when the words don't settle it. */
export async function previewCost(line: string): Promise<Preview> {
  const p = parseCostLine(line);
  let head = p.head,
    headSource: Preview['headSource'] = p.head ? 'words' : null;
  if (!head && readerEnabled() && line.trim()) {
    try {
      const c = await classifyCost(line);
      if (c.head) {
        head = c.head;
        headSource = 'claude';
      }
    } catch {
      /* the person picks the head */
    }
  }
  return {
    what: p.what,
    amount: p.amount === null ? '' : plainRupees(p.amount),
    head,
    headSource,
    paidBy: p.paidBy,
    problem: p.problem,
  };
}

export interface CostInput {
  line: string;
  what: string;
  amount: string;
  head: string;
  headSource: 'words' | 'claude' | 'person';
  paidBy: string;
  tillNote?: string;
}
type AnyEntry = ReturnType<typeof cost>;
const wire = (e: AnyEntry) => ({
  memo: e.memo,
  rule_version: e.ruleVersion,
  lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })),
});
const isHead = (h: string): h is CostHead => COST_HEADS.some((x) => x.code === h);
const readAmount = (typed: string): Kobo | string => {
  try {
    return parseRupees(typed);
  } catch {
    return `The amount "${typed}" is unclear. Type it like 4,800.`;
  }
};

export async function submitCost(who: Who, input: CostInput): Promise<ActResult> {
  if (input.what.trim().length < 2) return { ok: false, message: 'Say what the cost was for.' };
  if (!isHead(input.head)) return { ok: false, message: 'Pick the kind of cost.' };
  if (!['bank', 'cash', 'accrued'].includes(input.paidBy))
    return { ok: false, message: 'Say how it was paid: bank, cash, or still owed.' };
  let amount: Kobo;
  try {
    amount = parseRupees(input.amount);
  } catch {
    return { ok: false, message: `The amount "${input.amount}" is unclear. Type it like 4,80,000.` };
  }
  // The entry is built now for the owner's cost; for anyone else's it is built when the owner approves.
  const e = cost({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: 'cost:new',
    head: input.head,
    what: input.what.trim(),
    amount,
    paidBy: input.paidBy as PaidBy,
  });
  try {
    const r = await rpc<{ status: string }>('service', 'submit_cost', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_line: input.line || input.what,
      p_what: input.what,
      p_amount: amount,
      p_head: input.head,
      p_head_source: input.headSource,
      p_paid_by: input.paidBy,
      p_entry: wire(e),
      p_till_note: input.paidBy === 'cash' ? input.tillNote?.trim() || null : null,
    });
    return { ok: true, status: r.status };
  } catch (err) {
    return failed(err);
  }
}

export async function decideCost(
  who: Who,
  id: number,
  approve: boolean,
  note: string,
  head: string | null,
): Promise<ActResult> {
  const [c] = await select<CostRow>(
    'service',
    `costs?select=id,what,amount_kobo,head,paid_by,status&id=eq.${id}&outlet_id=eq.${who.outletId}`,
  );
  if (!c) return { ok: false, message: 'No such cost here.' };
  const useHead = (head && isHead(head) ? head : c.head) as CostHead;
  const e = approve
    ? cost({
        outletId: who.outletId,
        businessDate: today(),
        idempotencyKey: `cost:${id}`,
        head: useHead,
        what: c.what,
        amount: c.amount_kobo as Kobo,
        paidBy: c.paid_by,
      })
    : null;
  try {
    const r = await rpc<{ status: string }>('service', 'decide_cost', {
      p_cost: id,
      p_by: who.personId,
      p_approve: approve,
      p_note: note.trim() || null,
      p_head: useHead,
      p_entry: e ? wire(e) : null,
    });
    return { ok: true, status: r.status };
  } catch (err) {
    return failed(err);
  }
}

/** The GM sends a cost waiting for them on to the owner, saying why it should go ahead. */
export async function forwardCost(who: Who, id: number, note: string): Promise<ActResult> {
  if (note.trim().length < 3) return { ok: false, message: 'Say in a note why it should go ahead.' };
  try {
    await rpc('service', 'forward_cost', { p_cost: id, p_by: who.personId, p_note: note.trim() });
    return { ok: true };
  } catch (err) {
    return failed(err);
  }
}

/** A photo from the form, stored under its fingerprint; a string when it can't be used. */
async function storePhoto(
  outletId: string,
  photo: File | null,
): Promise<{ path: string; sha256: string; mime: string; bytes: number } | null | string> {
  if (!photo || !photo.size) return null;
  if (!PHOTO_TYPES[photo.type]) return 'Attach the bill as a photo (JPEG, PNG, WebP or HEIC).';
  try {
    const s = await putEvidence(outletId, await photo.arrayBuffer(), photo.type);
    return { ...s, mime: photo.type };
  } catch (e) {
    return e instanceof Error ? e.message : 'The photo could not be stored. Try again.';
  }
}

export interface SpendInput {
  what: string;
  amount: string;
  head: string;
  paidBy: string;
  spentOn: string;
  note: string;
}
/** Someone hands in a bill they paid on the outlet's behalf: from their own pocket (owed back to them) or from the cash counter. */
export async function submitSpend(
  who: Who,
  input: SpendInput,
  photo: File | null,
): Promise<ActResult & { id?: number }> {
  if (input.what.trim().length < 2) return { ok: false, message: 'Say what it was for.' };
  if (!isHead(input.head)) return { ok: false, message: 'Pick the kind of cost.' };
  if (input.paidBy !== 'staff' && input.paidBy !== 'cash')
    return { ok: false, message: 'Say whether you paid it yourself or from the cash counter.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.spentOn) || input.spentOn > today())
    return { ok: false, message: 'Pick the day on the bill, today or earlier.' };
  const amount = readAmount(input.amount);
  if (typeof amount === 'string') return { ok: false, message: amount };
  if (!photo || !photo.size) return { ok: false, message: 'Add a photo of the bill.' };
  const stored = await storePhoto(who.outletId, photo);
  if (typeof stored === 'string') return { ok: false, message: stored };
  // Built now for the owner's own spend, which posts at once; anyone else's is built when it's approved.
  const e = cost({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: 'cost:new',
    head: input.head,
    what: input.what.trim(),
    amount,
    paidBy: input.paidBy,
  });
  try {
    const r = await rpc<{ cost_id: number; status: string }>('service', 'submit_staff_spend', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_what: input.what.trim(),
      p_amount: amount,
      p_head: input.head,
      p_paid_by: input.paidBy,
      p_spent_on: input.spentOn,
      p_photo: stored,
      p_note: input.note.trim() || null,
      p_entry: wire(e),
    });
    return { ok: true, status: r.status, id: r.cost_id };
  } catch (err) {
    return failed(err);
  }
}

/** A posted spend paid back whole to whoever is owed: from the cash counter (the GM or the owner) or the bank (the owner). */
export async function repayStaff(who: Who, id: number, paidFrom: 'cash' | 'bank'): Promise<ActResult> {
  const [c] = await select<CostRow>(
    'service',
    `costs?select=id,what,amount_kobo,owed_to,status,paid_by&id=eq.${id}&outlet_id=eq.${who.outletId}`,
  );
  if (!c || c.paid_by !== 'staff' || !c.owed_to) return { ok: false, message: 'That isn’t a spend owed to staff.' };
  const [p] = await select<{ display_name: string }>('service', `people?select=display_name&id=eq.${c.owed_to}`);
  const e = staffRepayment({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: `repay:${id}`,
    what: c.what,
    person: p?.display_name ?? 'staff',
    amount: c.amount_kobo as Kobo,
    paidFrom,
  });
  try {
    await rpc('service', 'repay_staff', { p_cost: id, p_by: who.personId, p_paid_from: paidFrom, p_entry: wire(e) });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: message(err) };
  }
}

export interface Owed {
  person_id: string;
  owed_kobo: number;
  spends: number;
}
export const owedToStaff = (outletId: string) => rpc<Owed[]>('service', 'owed_to_staff', { p_outlet: outletId });

export interface DoneInput {
  actual: string;
  paidBy: string;
  head: string;
  note: string;
  tillNote?: string;
}
/**
 * An approved request marked done with what it actually cost. It posts as a cost at once within the limits; above them it
 * waits for the owner (or, from staff without an estimate, for the GM). Nothing spent: closeRequest.
 */
export async function completeRequest(
  who: Who,
  id: number,
  input: DoneInput,
  photo: File | null,
): Promise<ActResult & { waitsFor?: 'gm' | 'owner' | null }> {
  if (!['cash', 'bank', 'accrued', 'staff'].includes(input.paidBy))
    return { ok: false, message: 'Say how it was paid.' };
  if (!isHead(input.head)) return { ok: false, message: 'Pick the kind of cost.' };
  const amount = readAmount(input.actual);
  if (typeof amount === 'string') return { ok: false, message: amount };
  if ((input.paidBy === 'cash' || input.paidBy === 'staff') && (!photo || !photo.size))
    return { ok: false, message: 'Add a photo of the bill.' };
  const stored = await storePhoto(who.outletId, photo);
  if (typeof stored === 'string') return { ok: false, message: stored };
  const [r] = await select<{ title: string }>(
    'service',
    `requests?select=title&id=eq.${id}&outlet_id=eq.${who.outletId}`,
  );
  if (!r) return { ok: false, message: 'No such request here.' };
  const e = cost({
    outletId: who.outletId,
    businessDate: today(),
    idempotencyKey: 'cost:new',
    head: input.head,
    what: r.title,
    amount,
    paidBy: input.paidBy as CostPaidBy,
  });
  const note = [input.note.trim(), input.paidBy === 'cash' ? input.tillNote?.trim() : ''].filter(Boolean).join('. ');
  try {
    const res = await rpc<{ status: string; waits_for: 'gm' | 'owner' | null }>('service', 'complete_request', {
      p_request: id,
      p_by: who.personId,
      p_actual: amount,
      p_paid_by: input.paidBy,
      p_head: input.head,
      p_photo: stored,
      p_note: note || null,
      p_entry: wire(e),
    });
    return { ok: true, status: res.status, waitsFor: res.waits_for };
  } catch (err) {
    return failed(err);
  }
}
