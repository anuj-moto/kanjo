'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { LOCK_TIMES } from '@kanjo/core';
import { getViewer, has } from '@/server/session';
import { type ActResult, setDayLock } from '@/server/close';

/** The owner or the GM sets when days lock: by themselves at a time, or only by hand. */
export async function saveDayLock(auto: boolean, time: string): Promise<ActResult> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { ok: false, message: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner', 'gm')) return { ok: false, message: 'Only the owner or the GM sets the day lock.' };
  if (!LOCK_TIMES.includes(time)) return { ok: false, message: 'Pick a lock time from the list.' };
  const r = await setDayLock({ personId: v.signedIn.id, outletId: v.outlet.id }, auto, time);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
