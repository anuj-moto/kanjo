'use server';
import { redirect } from 'next/navigation';
import { insert } from '../server/db';
import { choosePin, signInWithPin, type ActResult, type SignInResult } from '../server/auth';
import { isAccountType } from '../lib/account-types';
import {
  addOutlet,
  setOutletDetails,
  type AddOutletResult,
  type DetailsInput,
  type SaveResult,
} from '../server/outlets';
import { revalidatePath } from 'next/cache';
import {
  devLoginEnabled,
  endSession,
  getViewer,
  mayViewAs,
  setOutlet,
  setViewAs,
  startSession,
} from '../server/session';

export async function signInAs(formData: FormData) {
  if (!devLoginEnabled()) redirect('/login');
  await startSession(String(formData.get('personId')));
  redirect('/');
}

export async function signOut() {
  await endSession();
  redirect('/login');
}

export async function switchOutlet(formData: FormData) {
  const viewer = await getViewer();
  const id = String(formData.get('outletId'));
  if (viewer?.canSwitchOutlet && viewer.outlets.some((o) => o.id === id)) await setOutlet(id);
  redirect('/');
}

/** An outlet's details as the outlet form sends them. */
const detailsFrom = (f: FormData): DetailsInput => {
  const v = (k: string) => String(f.get(k) ?? '');
  return {
    kind: v('kind'),
    address: v('address'),
    city: v('city'),
    phone: v('phone'),
    country: v('phoneCountry'),
    email: v('email'),
    hours: v('hours'),
    seats: v('seats'),
    taxId: v('taxId'),
    posTag: v('posTag'),
  };
};

/** The owner adds an outlet (another restaurant or branch) with its details, then moves to it to set it up. */
export async function addOutletAction(_prev: AddOutletResult | null, formData: FormData): Promise<AddOutletResult> {
  const viewer = await getViewer();
  if (!viewer || viewer.readOnly || !viewer.canViewAs) return { ok: false, message: 'Only the owner adds an outlet.' };
  const r = await addOutlet(viewer.signedIn.id, String(formData.get('name') ?? ''), detailsFrom(formData));
  if (!r.ok) return r;
  await setOutlet(r.id);
  redirect('/today');
}

/** The owner saves the details of the outlet on screen. */
export async function saveOutletAction(_prev: SaveResult | null, formData: FormData): Promise<SaveResult> {
  const viewer = await getViewer();
  if (!viewer?.outlet || viewer.readOnly || !viewer.canViewAs)
    return { ok: false, message: 'Only the owner changes an outlet’s details.' };
  const r = await setOutletDetails(viewer.signedIn.id, viewer.outlet.id, detailsFrom(formData));
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}

/**
 * The owner sees the app as someone at one of their own outlets (read only), or stops. Anyone else, such as a person
 * in another business, is refused: no cookie is set and the owner goes home.
 */
export async function viewAs(formData: FormData) {
  const viewer = await getViewer();
  if (!viewer?.canViewAs) redirect('/');
  const id = String(formData.get('personId') ?? '');
  if (!id || id === viewer.signedIn.id) {
    await setViewAs(null);
    redirect('/');
  }
  if (!(await mayViewAs(viewer, id))) redirect('/');
  await setViewAs(id);
  await insert('service', 'audit_log', { actor: viewer.signedIn.id, action: 'view_as', detail: { target: id } }).catch(
    () => {
      /* a record, not a gate */
    },
  );
  redirect('/');
}

/** The sign-in form: account type, phone number and PIN. A temporary PIN goes straight to choosing their own. */
export async function signIn(_prev: SignInResult | null, formData: FormData): Promise<SignInResult> {
  const type = formData.get('type');
  const r = await signInWithPin(
    String(formData.get('phone') ?? ''),
    String(formData.get('pin') ?? ''),
    String(formData.get('country') ?? ''),
    isAccountType(type) ? type : null,
  );
  if (r.ok) redirect(r.mustChangePin ? '/set-pin' : r.home);
  return r;
}

/** Their own new PIN. Without the old one only right after signing in with a temporary PIN. */
export async function setOwnPin(_prev: ActResult | null, formData: FormData): Promise<ActResult> {
  const viewer = await getViewer();
  if (!viewer) redirect('/login');
  if (viewer.readOnly) return { ok: false, message: 'Stop viewing as someone else first.' };
  const old = viewer.mustChangePin ? null : String(formData.get('old') ?? '');
  const r = await choosePin(
    viewer.signedIn.id,
    String(formData.get('pin') ?? ''),
    String(formData.get('confirm') ?? ''),
    old,
  );
  if (r.ok && viewer.mustChangePin) redirect('/');
  return r;
}
