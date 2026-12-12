'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, decideCost, forwardCost, repayStaff } from '@/server/costs';

async function acting(roles: ('owner' | 'gm')[], refused: string) {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, ...roles)) return { error: refused };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

/** The owner decides any cost; the GM decides the spends and request costs waiting for them (the database holds the limits). */
export async function judgeCost(id: number, approve: boolean, note: string, head: string | null): Promise<ActResult> {
  const r = await acting(['owner', 'gm'], 'Only the owner or the GM decides costs.');
  if ('error' in r) return { ok: false, message: r.error! };
  const res = await decideCost(r.who, id, approve, note, head);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function sendCostOn(id: number, note: string): Promise<ActResult> {
  const r = await acting(['gm'], 'Only the GM sends a cost on to the owner.');
  if ('error' in r) return { ok: false, message: r.error! };
  const res = await forwardCost(r.who, id, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function payBack(id: number, from: 'cash' | 'bank'): Promise<ActResult> {
  const r = await acting(
    from === 'bank' ? ['owner'] : ['owner', 'gm'],
    from === 'bank' ? 'Only the owner pays back from the bank.' : 'Only the GM or the owner pays staff back.',
  );
  if ('error' in r) return { ok: false, message: r.error! };
  const res = await repayStaff(r.who, id, from);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
