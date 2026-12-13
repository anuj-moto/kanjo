'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, type LineInput, decideAdjustment, proposeAdjustment } from '@/server/adjustments';

async function who(owner: boolean) {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, ...(owner ? ['owner' as const] : ['owner' as const, 'accountant' as const])))
    return {
      error: owner ? 'Only the owner approves adjustments.' : 'Only the accountant or the owner proposes adjustments.',
    };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}
export async function propose(reason: string, lines: LineInput[]): Promise<ActResult> {
  const r = await who(false);
  if ('error' in r) return { ok: false, message: r.error! };
  const res = await proposeAdjustment(r.who!, reason, lines);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
export async function decide(id: number, approve: boolean, note: string): Promise<ActResult> {
  const r = await who(true);
  if ('error' in r) return { ok: false, message: r.error! };
  const res = await decideAdjustment(r.who!, id, approve, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
