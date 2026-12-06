'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer, has } from '@/server/session';
import { type ActResult, addStatement, explainItem, matchLine, noteLine, recordBankBalance, recordSupplierStatement, signMonth } from '@/server/accountant';

async function keeper(): Promise<{ who: { personId: string; outletId: string }; owner: boolean } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'accountant', 'owner')) return { error: 'Only the accountant or the owner reconciles.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id }, owner: has(v, 'owner') };
}
const done = (r: ActResult) => { if (r.ok) revalidatePath('/', 'layout'); return r; };

export async function saveBankBalance(asOf: string, balance: string, note: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await recordBankBalance(r.who, asOf, balance, note));
}
export async function pasteStatement(csv: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await addStatement(r.who, csv));
}
export async function matchStatementLine(lineId: number, paymentId: number): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await matchLine(r.who, lineId, paymentId));
}
export async function explainStatementLine(lineId: number, note: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await noteLine(r.who, lineId, note));
}
export async function saveSupplierStatement(supplierId: string, periodEnd: string, balance: string, note: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await recordSupplierStatement(r.who, supplierId, periodEnd, balance, note));
}
export async function explainDifference(id: number, explanation: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await explainItem(r.who, id, explanation));
}
export async function signTheMonth(month: string): Promise<ActResult> {
  const r = await keeper(); return 'error' in r ? { ok: false, message: r.error } : done(await signMonth(r.who, month, r.owner));
}
