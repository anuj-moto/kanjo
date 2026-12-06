'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canResolve, getViewer } from '@/server/session';
import { type Action, type ActResult, type FixInput, fixBill, resolveBill } from '@/server/exceptions';

async function reviewer(): Promise<{ by: string; outletId: string } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else. Stop viewing as them to act on a bill.' };
  if (!canResolve(v)) return { error: 'Only the GM or the owner acts on exceptions.' };
  return { by: v.signedIn.id, outletId: v.outlet.id };
}

export async function fixException(id: number, input: FixInput): Promise<ActResult> {
  const r = await reviewer();
  if ('error' in r) return { kind: 'invalid', message: r.error };
  const res = await fixBill(r.by, r.outletId, id, input);
  if (res.kind === 'done') revalidatePath('/', 'layout');
  return res;
}

export async function resolveException(id: number, action: Action, note: string): Promise<ActResult> {
  const r = await reviewer();
  if ('error' in r) return { kind: 'invalid', message: r.error };
  const res = await resolveBill(r.by, r.outletId, id, action, note);
  if (res.kind === 'done') revalidatePath('/', 'layout');
  return res;
}
