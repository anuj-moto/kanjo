'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, lockDay, unlockDay } from '@/server/close';

export async function unlockTheDay(date: string, reason: string): Promise<ActResult> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { ok: false, message: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner')) return { ok: false, message: 'Only the owner can unlock a day.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Pick the day again.' };
  const r = await unlockDay({ personId: v.signedIn.id, outletId: v.outlet.id }, date, reason);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}

export async function lockTheDay(date: string): Promise<ActResult> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { ok: false, message: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner', 'gm')) return { ok: false, message: 'Only the owner or the GM locks a day.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Pick the day again.' };
  const r = await lockDay({ personId: v.signedIn.id, outletId: v.outlet.id }, date);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
