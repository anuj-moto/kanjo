'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, proposePolicy, signPolicy } from '@/server/policy';

async function signer(): Promise<{ personId: string } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner', 'accountant')) return { error: 'Only the owner or the accountant changes the limits.' };
  return { personId: v.signedIn.id };
}
export async function proposeLimits(
  version: string,
  from: string,
  values: Record<string, string>,
  note: string,
): Promise<ActResult> {
  const r = await signer();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await proposePolicy(r, version, from, values, note);
  if (res.ok) revalidatePath('/limits');
  return res;
}
export async function signLimits(version: string): Promise<ActResult> {
  const r = await signer();
  if ('error' in r) return { ok: false, message: r.error };
  const res = await signPolicy(r, version);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
