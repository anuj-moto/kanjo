'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import {
  type SupplierInput,
  type SupplierResult,
  addAlias,
  addSupplier,
  decideSupplier,
  removeAlias,
  setSupplierActive,
  updateSupplier,
} from '@/server/suppliers';

async function manager(): Promise<{ who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'gm', 'owner')) return { error: 'Only the GM or the owner manages suppliers.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}
const done = (r: SupplierResult) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};

export async function proposeSupplier(input: SupplierInput): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await addSupplier(r.who, input));
}
export async function editSupplier(id: string, input: SupplierInput): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await updateSupplier(r.who, id, input));
}
export async function judgeSupplier(id: string, approve: boolean, note: string): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await decideSupplier(r.who, id, approve, note));
}

export async function nameSupplier(id: string, alias: string): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await addAlias(r.who, id, alias));
}
export async function forgetName(aliasId: number): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await removeAlias(r.who, aliasId));
}
export async function switchSupplier(id: string, active: boolean): Promise<SupplierResult> {
  const r = await manager();
  return 'error' in r ? { ok: false, message: r.error } : done(await setSupplierActive(r.who, id, active));
}
