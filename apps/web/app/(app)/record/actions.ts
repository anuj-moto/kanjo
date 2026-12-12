'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canReceive, getViewer, has, type Viewer } from '@/server/session';
import { type RequestInput, type RequestResult, submitRequest } from '@/server/requests';
import { type TypedInput, type TypedResult, addPhotoLater, submitTyped } from '@/server/typed-bill';
import {
  type ActResult as CostResult,
  type CostInput,
  type Preview,
  previewCost,
  submitCost,
  submitSpend,
} from '@/server/costs';

async function acting(
  allowed: (v: Viewer) => boolean,
  refused: string,
): Promise<{ who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!allowed(v)) return { error: refused };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function sendTypedBill(input: TypedInput): Promise<TypedResult> {
  const r = await acting(canReceive, 'Receiving bills is not one of your duties here.');
  if ('error' in r) return { kind: 'invalid', message: r.error };
  const res = await submitTyped(r.who, input);
  if (res.kind === 'sent') revalidatePath('/', 'layout');
  return res;
}

export async function sendRequest(input: RequestInput): Promise<RequestResult> {
  const r = await acting(
    (v) => has(v, 'staff', 'gm', 'owner'),
    'Only people working at this outlet can ask for things.',
  );
  if ('error' in r) return { ok: false, message: r.error };
  const res = await submitRequest(r.who, input);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function addPhotoToBill(fd: FormData): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await acting(canReceive, 'Receiving bills is not one of your duties here.');
  if ('error' in r) return { ok: false, message: r.error };
  const file = fd.get('photo'),
    kind = fd.get('kind'),
    id = Number(fd.get('documentId'));
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: 'The photo didn’t come through. Take it again.' };
  if ((kind !== 'bill_photo' && kind !== 'goods_photo') || !Number.isInteger(id))
    return { ok: false, message: 'Unknown photo.' };
  const res = await addPhotoLater(r.who, id, kind, file);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function readCostLine(line: string): Promise<Preview> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  return previewCost(line);
}

export async function sendCost(input: CostInput): Promise<CostResult> {
  const r = await acting(
    (v) => has(v, 'gm', 'owner', 'accountant'),
    'Only the GM, the accountant or the owner records costs.',
  );
  if ('error' in r) return { ok: false, message: r.error };
  const res = await submitCost(r.who, input);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

/** Money someone spent for the outlet, handed in with a photo of the bill. Sent as a form so the photo travels with it. */
export async function sendSpend(fd: FormData): Promise<CostResult> {
  const r = await acting(
    (v) => has(v, 'staff', 'gm', 'owner'),
    'Only people working at this outlet hand in what they spent.',
  );
  if ('error' in r) return { ok: false, message: r.error };
  const photo = fd.get('photo');
  const text = (k: string) => String(fd.get(k) ?? '');
  const res = await submitSpend(
    r.who,
    {
      what: text('what'),
      amount: text('amount'),
      head: text('head'),
      paidBy: text('paidBy'),
      spentOn: text('spentOn'),
      note: text('note'),
    },
    photo instanceof File && photo.size ? photo : null,
  );
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
