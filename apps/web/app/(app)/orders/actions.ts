'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canOrder, canReceive, canResolve, getViewer, type Viewer } from '@/server/session';
import {
  type ActResult,
  type OrderInput,
  type ReviewInput,
  type SendResult,
  type SplitResult,
  type Who,
  markDidntCome,
  markSent,
  reviewOrder,
  sendOrders,
  setStanding,
  splitOrderText,
} from '@/server/orders';

async function acting(allowed: (v: Viewer) => boolean, refused: string): Promise<{ who: Who } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!allowed(v)) return { error: refused };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function splitOrder(text: string): Promise<SplitResult> {
  const r = await acting(canOrder, 'Ordering is not one of your duties here.');
  if ('error' in r) return { kind: 'failed', requestId: null, message: r.error };
  if (!text.trim()) return { kind: 'failed', requestId: null, message: 'Type what the kitchen needs first.' };
  if (text.length > 4000)
    return { kind: 'failed', requestId: null, message: 'That message is too long. Split it in two.' };
  return splitOrderText(r.who, text.trim());
}

export async function placeOrders(input: OrderInput): Promise<SendResult> {
  const r = await acting(canOrder, 'Ordering is not one of your duties here.');
  if ('error' in r) return { kind: 'invalid', message: r.error };
  const res = await sendOrders(r.who, input);
  if (res.kind === 'sent') revalidatePath('/', 'layout');
  return res;
}

export async function decideOrder(id: number, input: ReviewInput): Promise<ActResult> {
  const r = await acting(canResolve, 'Only the GM or the owner decides orders.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await reviewOrder(r.who, id, input);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function repeatOrder(id: number, on: boolean): Promise<ActResult> {
  const r = await acting(canResolve, 'Only the GM or the owner changes a standing order.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await setStanding(r.who, id, on);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function didntCome(orderId: number, note: string): Promise<ActResult> {
  const r = await acting(canReceive, 'Receiving deliveries is not one of your duties here.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await markDidntCome(r.who, orderId, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function sentToSupplier(id: number, forDate: string | null, note: string): Promise<ActResult> {
  const r = await acting(canResolve, 'Only the GM or the owner sends orders to suppliers.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await markSent(r.who, id, forDate, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
