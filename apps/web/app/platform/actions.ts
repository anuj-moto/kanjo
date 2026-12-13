'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import type { SignInResult } from '@/server/auth';
import {
  addBusinessOutlet,
  createBusiness,
  newOwnerPin,
  saveSettings,
  setBusinessStatus,
  setOutletSalesSource,
  type Created,
  type Done,
  type NewPin,
} from '@/server/platform/businesses';
import { endPlatformSession, requirePlatformAdmin, signInPlatform } from '@/server/platform/session';

// The platform console's actions. Each one checks the platform admin first (outside any try, so the redirect to the
// sign-in page goes through); the functions they call check again before they touch the database.

const field = (f: FormData, name: string) => String(f.get(name) ?? '');

/** The console's sign-in form: phone number and PIN (no account type). Right: into the console. */
export async function platformSignIn(_prev: SignInResult | null, formData: FormData): Promise<SignInResult> {
  const r = await signInPlatform(field(formData, 'phone'), field(formData, 'pin'), field(formData, 'country'));
  if (r.ok) redirect('/platform');
  return r;
}

export async function platformSignOut() {
  await endPlatformSession();
  redirect('/platform/login');
}

/** A new business, its first outlet and owner. The answer carries the owner's temporary PIN, shown once. */
export async function createBusinessAction(_prev: Created | null, formData: FormData): Promise<Created> {
  await requirePlatformAdmin();
  const r = await createBusiness({
    name: field(formData, 'name'),
    legalName: field(formData, 'legalName'),
    gstin: field(formData, 'gstin'),
    state: field(formData, 'state'),
    gstRate: field(formData, 'gstRate'),
    outletName: field(formData, 'outletName'),
    ownerName: field(formData, 'ownerName'),
    ownerPhone: field(formData, 'ownerPhone'),
    ownerCountry: field(formData, 'ownerCountry'),
  });
  if (r.ok) revalidatePath('/platform', 'layout');
  return r;
}

/** A business's settings form. */
export async function saveSettingsAction(_prev: Done | null, formData: FormData): Promise<Done> {
  await requirePlatformAdmin();
  const r = await saveSettings(field(formData, 'business'), {
    name: field(formData, 'name'),
    legalName: field(formData, 'legalName'),
    gstin: field(formData, 'gstin'),
    state: field(formData, 'state'),
    gstRate: field(formData, 'gstRate'),
    address: field(formData, 'address'),
    serviceCharge: field(formData, 'serviceCharge'),
    discountLimit: field(formData, 'discountLimit'),
  });
  if (r.ok) revalidatePath('/platform', 'layout');
  return r;
}

/** Another outlet for the business on screen. */
export async function addOutletAction(_prev: Done | null, formData: FormData): Promise<Done> {
  await requirePlatformAdmin();
  const r = await addBusinessOutlet(field(formData, 'business'), field(formData, 'name'));
  if (r.ok) revalidatePath('/platform', 'layout');
  return r;
}

/** Where an outlet's sales come from: another POS, or its own tables (the floor). */
export async function setSalesSourceAction(outletId: string, source: string): Promise<Done> {
  await requirePlatformAdmin();
  const r = await setOutletSalesSource(outletId, source);
  if (r.ok) revalidatePath('/platform', 'layout');
  return r;
}

/** Suspend (a reason is required) or reactivate. */
export async function setStatusAction(
  businessId: string,
  status: 'active' | 'suspended',
  reason: string,
): Promise<Done> {
  await requirePlatformAdmin();
  const r = await setBusinessStatus(businessId, status, reason);
  if (r.ok) revalidatePath('/platform', 'layout');
  return r;
}

/** A new temporary PIN for an owner of the business; the answer carries it, shown once. */
export async function newOwnerPinAction(businessId: string, personId: string): Promise<NewPin> {
  await requirePlatformAdmin();
  const r = await newOwnerPin(businessId, personId);
  if (r.ok) revalidatePath(`/platform/businesses/${businessId}`);
  return r;
}
