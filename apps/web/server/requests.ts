import { parseRupees } from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';

// General requests: anything the kitchen or the floor needs that isn't a supplier order (a gas refill, a repair,
// cleaning supplies). Staff ask the GM, who decides or sends it on to the owner; the GM asks the owner.

export type RequestKind = 'food' | 'operational' | 'maintenance' | 'other';
export type RequestStatus = 'submitted' | 'escalated' | 'approved' | 'rejected' | 'done';
export interface RequestRow {
  id: number;
  outlet_id: string;
  kind: RequestKind;
  title: string;
  details: string | null;
  estimate_kobo: number | null;
  needed_by: string | null;
  status: RequestStatus;
  created_by: string;
  created_at: string;
  escalated_by: string | null;
  escalated_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  self_approved: boolean;
  done_by: string | null;
  done_at: string | null;
}
export const KIND_LABEL: Record<RequestKind, string> = {
  food: 'Food',
  operational: 'Operational',
  maintenance: 'Repair',
  other: 'Other',
};
const R_SELECT =
  'id,outlet_id,kind,title,details,estimate_kobo,needed_by,status,created_by,created_at,escalated_by,escalated_at,decided_by,decided_at,note,self_approved,done_by,done_at';

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';

export const listRequests = (personId: string, outletId: string, filter = '') =>
  select<RequestRow>(
    { personId },
    `requests?select=${R_SELECT}&outlet_id=eq.${outletId}${filter}&order=created_at.desc&limit=100`,
  );
export async function requestDetail(personId: string, id: number) {
  const [r] = await select<RequestRow>({ personId }, `requests?select=${R_SELECT}&id=eq.${id}`);
  return r ?? null;
}

export interface RequestInput {
  kind: string;
  title: string;
  details: string;
  estimate: string;
  neededBy: string;
}
export type RequestResult = { ok: true; id: number; status: RequestStatus } | { ok: false; message: string };

export async function submitRequest(who: Who, input: RequestInput): Promise<RequestResult> {
  if (!['food', 'operational', 'maintenance', 'other'].includes(input.kind))
    return { ok: false, message: 'Say what kind of request it is.' };
  if (input.title.trim().length < 3) return { ok: false, message: 'Say what you need in a few words.' };
  if (input.title.trim().length > 120)
    return { ok: false, message: 'Keep the title short; put the rest in the details.' };
  let estimate: number | null = null;
  if (input.estimate.trim()) {
    try {
      estimate = parseRupees(input.estimate);
    } catch {
      return { ok: false, message: `The cost "${input.estimate}" is unclear. Type it like 45,000.` };
    }
  }
  if (input.neededBy && (!/^\d{4}-\d{2}-\d{2}$/.test(input.neededBy) || input.neededBy < today()))
    return { ok: false, message: 'Pick today or a later day.' };
  try {
    const r = await rpc<{ request_id: number; status: RequestStatus }>('service', 'submit_request', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_kind: input.kind,
      p_title: input.title.trim(),
      p_details: input.details.trim() || null,
      p_estimate: estimate,
      p_needed_by: input.neededBy || null,
    });
    return { ok: true, id: r.request_id, status: r.status };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export type ActResult = { ok: true } | { ok: false; message: string };
export async function reviewRequest(
  who: Who,
  id: number,
  action: 'approve' | 'escalate' | 'reject',
  note: string,
): Promise<ActResult> {
  try {
    await rpc('service', 'review_request', {
      p_request: id,
      p_by: who.personId,
      p_action: action,
      p_note: note.trim() || null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
export async function closeRequest(who: Who, id: number, note: string): Promise<ActResult> {
  try {
    await rpc('service', 'close_request', { p_request: id, p_by: who.personId, p_note: note.trim() || null });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}
