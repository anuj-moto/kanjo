'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canResolve, getViewer, type Viewer } from '@/server/session';
import { type ActResult, closeRequest, reviewRequest } from '@/server/requests';

async function who(): Promise<{ v: Viewer; who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  return { v, who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function decideRequest(id: number, action: 'approve' | 'escalate' | 'reject', note: string): Promise<ActResult> {
  const r = await who();
  if ('error' in r) return { ok: false, message: r.error };
  if (!canResolve(r.v)) return { ok: false, message: 'Only the GM or the owner decides requests.' };
  const res = await reviewRequest(r.who, id, action, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function markRequestDone(id: number, note: string): Promise<ActResult> {
  const r = await who();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await closeRequest(r.who, id, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
