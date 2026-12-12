'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, payAdvance, payBills, setDueDate, applyAdvanceToBill } from '@/server/payments';

async function acting(
  roles: ('gm' | 'owner')[],
  refused: string,
): Promise<{ who: { personId: string; outletId: string } } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, ...roles)) return { error: refused };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id } };
}

export async function changeDueDate(documentId: number, due: string, note: string): Promise<ActResult> {
  const r = await acting(['gm', 'owner'], 'Only the GM or the owner sets due dates.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await setDueDate(r.who, documentId, due, note);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

/** The owner's payment, with the transfer screenshot if attached. Sent as a form so the photo travels with it. */
export async function paySupplier(fd: FormData): Promise<ActResult> {
  const r = await acting(['owner'], 'Only the owner pays suppliers.');
  if ('error' in r) return { ok: false, message: r.error };
  let allocations: { documentId: number; amount: string }[];
  try {
    allocations = JSON.parse(String(fd.get('allocations') ?? '[]'));
  } catch {
    return { ok: false, message: 'Pick the bills again.' };
  }
  const proof = fd.get('proof');
  const res = await payBills(
    r.who,
    {
      key: String(fd.get('key') ?? ''),
      supplierId: String(fd.get('supplierId') ?? ''),
      method: String(fd.get('method') ?? ''),
      reference: String(fd.get('reference') ?? ''),
      allocations,
      tillNote: String(fd.get('tillNote') ?? ''),
    },
    proof instanceof File && proof.size ? proof : null,
  );
  // No revalidation here: a bill paid in full leaves the list, and re-rendering now would take the "Payment sent"
  // receipt down with its row. The pay panel refreshes the screen once the owner closes the receipt.
  return res;
}

export async function payAnAdvance(fd: FormData): Promise<ActResult> {
  const r = await acting(['owner'], 'Only the owner pays an advance.');
  if ('error' in r) return { ok: false, message: r.error };
  const proof = fd.get('proof');
  const res = await payAdvance(
    r.who,
    {
      key: String(fd.get('key') ?? ''),
      supplierId: String(fd.get('supplierId') ?? ''),
      method: String(fd.get('method') ?? ''),
      reference: String(fd.get('reference') ?? ''),
      amount: String(fd.get('amount') ?? ''),
      confirmed: fd.get('confirmed') === 'yes',
      tillNote: String(fd.get('tillNote') ?? ''),
    },
    proof instanceof File && proof.size ? proof : null,
  );
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}

export async function setAdvanceAgainstBill(advanceId: number, billId: number, amount: string): Promise<ActResult> {
  const r = await acting(['owner'], 'Only the owner sets an advance against a bill.');
  if ('error' in r) return { ok: false, message: r.error };
  const res = await applyAdvanceToBill(r.who, advanceId, billId, amount);
  if (res.ok) revalidatePath('/', 'layout');
  return res;
}
