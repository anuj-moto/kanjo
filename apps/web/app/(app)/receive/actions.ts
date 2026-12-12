'use server';
import { after } from 'next/server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canReceive, getViewer } from '@/server/session';
import {
  type PhotoResult,
  type ReceiveResult,
  type RevealResult,
  type SubmitInput,
  type Who,
  addPhoto,
  reveal,
  startReads,
  submit,
} from '@/server/receive';

async function receiver(): Promise<{ who: Who } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else. Stop viewing as them to receive a bill.' };
  if (!canReceive(v)) return { error: 'Receiving bills is not one of your duties here.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function addBillPhoto(fd: FormData): Promise<PhotoResult> {
  const r = await receiver();
  if ('error' in r) return { ok: false, message: r.error };
  const file = fd.get('photo');
  const kind = fd.get('kind');
  const key = String(fd.get('docKey') ?? '');
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: 'The photo didn’t come through. Take it again.' };
  if (kind !== 'bill_photo' && kind !== 'goods_photo') return { ok: false, message: 'Unknown photo.' };
  if (!/^[0-9a-f-]{36}$/.test(key)) return { ok: false, message: 'Start the bill again.' };
  const res = await addPhoto(r.who, key, kind, file);
  // Claude starts reading the bill once the phone has its answer; actions run one at a time, so it mustn't wait here.
  if (res.ok && kind === 'bill_photo') after(() => startReads(res.evidenceId));
  return res;
}

export async function revealBill(documentId: number, typedTotal: string): Promise<RevealResult> {
  const r = await receiver();
  if ('error' in r) return { kind: 'invalid', message: r.error };
  return reveal(r.who, documentId, typedTotal);
}

export async function submitBill(input: SubmitInput): Promise<ReceiveResult> {
  const r = await receiver();
  if ('error' in r) return { kind: 'invalid', message: r.error };
  const res = await submit(r.who, input);
  if (res.kind === 'posted' || res.kind === 'exception') revalidatePath('/', 'layout');
  return res;
}
