'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import {
  type ActResult,
  type PasteResult,
  type ReplayResult,
  explainDay,
  pasteSheet,
  replay,
  signRun,
} from '@/server/parallel';

async function keeper(): Promise<{ who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'accountant', 'owner')) return { error: 'Only the accountant or the owner runs the comparison.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}
export async function compareSheet(month: string, csv: string): Promise<PasteResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await pasteSheet(r.who, month, csv);
  if (res.ok) revalidatePath('/reconcile/parallel');
  return res;
}
export async function replaySheetNow(csv: string): Promise<ReplayResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  return replay(r.who.outletId, csv);
}
export async function explainParallelDay(day: string, note: string): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await explainDay(r.who, day, note);
  if (res.ok) revalidatePath('/reconcile/parallel');
  return res;
}
export async function signParallelRun(note: string): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await signRun(r.who, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
