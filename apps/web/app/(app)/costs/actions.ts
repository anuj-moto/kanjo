'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, decideCost } from '@/server/costs';

export async function judgeCost(id: number, approve: boolean, note: string, head: string | null): Promise<ActResult> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { ok: false, message: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner')) return { ok: false, message: 'Only the owner approves costs.' };
  const r = await decideCost({ personId: v.signedIn.id, outletId: v.outlet.id }, id, approve, note, head);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
