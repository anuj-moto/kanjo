'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { canResolve, getViewer, type Viewer } from '@/server/session';
import { type ActResult, closeRequest, reviewRequest } from '@/server/requests';
import { type ActResult as CostResult, completeRequest } from '@/server/costs';

async function who(): Promise<{ v: Viewer; who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  return { v, who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function decideRequest(
  id: number,
  action: 'approve' | 'escalate' | 'reject',
  note: string,
): Promise<ActResult> {
  const r = await who();
  if ('error' in r) return { ok: false, message: r.error };
  if (!canResolve(r.v)) return { ok: false, message: 'Only the GM or the owner decides requests.' };
  const res = await reviewRequest(r.who, id, action, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

/**
 * An approved request marked done. With what it cost it posts as a cost (or waits for whoever approves it); with nothing
 * spent it just closes. Sent as a form so the bill photo travels with it.
 */
export async function markRequestDone(fd: FormData): Promise<CostResult & { waitsFor?: 'gm' | 'owner' | null }> {
  const r = await who();
  if ('error' in r) return { ok: false, message: r.error };
  const id = Number(fd.get('id'));
  if (!Number.isInteger(id)) return { ok: false, message: 'Unknown request.' };
  const text = (k: string) => String(fd.get(k) ?? '');
  const photo = fd.get('photo');
  const res =
    text('spent') === 'no'
      ? await closeRequest(r.who, id, text('note'))
      : await completeRequest(
          r.who,
          id,
          {
            actual: text('actual'),
            paidBy: text('paidBy'),
            head: text('head'),
            note: text('note'),
            tillNote: text('tillNote'),
          },
          photo instanceof File && photo.size ? photo : null,
        );
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
