'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { setTemporaryPin } from '@/server/auth';
import {
  type ActResult,
  addPerson,
  setAccess,
  setDuties,
  signOutEverywhere,
  switchOff,
  switchOn,
  updateAccount,
} from '@/server/people';

async function owner(): Promise<{ who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'owner')) return { error: 'Only the owner manages people.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}
const done = (r: ActResult) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};

export async function newPerson(
  name: string,
  role: string,
  duties: string[],
  email: string,
  phone: string,
  country: string,
): Promise<ActResult> {
  const r = await owner();
  return 'error' in r
    ? { ok: false, message: r.error }
    : done(await addPerson(r.who, name, role, duties, email, phone, country));
}
export async function editAccount(
  person: string,
  name: string,
  email: string,
  phone: string,
  country: string,
): Promise<ActResult> {
  const r = await owner();
  return 'error' in r
    ? { ok: false, message: r.error }
    : done(await updateAccount(r.who.personId, person, name, email, phone, country));
}
export async function giveAccess(
  person: string,
  outletId: string,
  role: string,
  duties: string[],
  replace: boolean,
): Promise<ActResult> {
  const r = await owner();
  return 'error' in r
    ? { ok: false, message: r.error }
    : done(await setAccess(r.who.personId, person, outletId, role, duties, replace));
}
export async function signOutAll(person: string): Promise<ActResult> {
  const r = await owner();
  return 'error' in r ? { ok: false, message: r.error } : done(await signOutEverywhere(r.who.personId, person));
}
export async function changeDuties(person: string, duties: string[]): Promise<ActResult> {
  const r = await owner();
  return 'error' in r ? { ok: false, message: r.error } : done(await setDuties(r.who, person, duties));
}
export async function endAccess(person: string, reason: string): Promise<ActResult> {
  const r = await owner();
  return 'error' in r ? { ok: false, message: r.error } : done(await switchOff(r.who, person, reason));
}
export async function restoreAccess(person: string, reason: string): Promise<ActResult> {
  const r = await owner();
  return 'error' in r ? { ok: false, message: r.error } : done(await switchOn(r.who, person, reason));
}

export async function setPinFor(person: string, pin: string): Promise<ActResult> {
  const r = await owner();
  return 'error' in r ? { ok: false, message: r.error } : done(await setTemporaryPin(r.who.personId, person, pin));
}
