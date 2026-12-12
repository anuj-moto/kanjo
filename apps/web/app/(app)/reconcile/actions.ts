'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { floorOn, getViewer, has } from '@/server/session';
import { proposeTaxCorrection, type TypedDay } from '@/server/tax-split';
import {
  type ActResult,
  addStatement,
  explainItem,
  matchLine,
  noteLine,
  recordBankBalance,
  recordSupplierStatement,
  signMonth,
} from '@/server/accountant';
import type { Platform } from '@kanjo/core';
import {
  type PayoutInput,
  type SettlementInput,
  matchMoneyIn,
  previewPayoutFile,
  previewSettlementFile,
  recordPayout,
  recordSettlement,
  setPlatformTerms,
  typedSettlement,
} from '@/server/money-in';
import { recordBillGst, recordStockCount, saveTallyNames, setInputCredit } from '@/server/month-reports';

async function keeper(): Promise<{ who: { personId: string; outletId: string }; owner: boolean } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, 'accountant', 'owner')) return { error: 'Only the accountant or the owner reconciles.' };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id }, owner: has(v, 'owner') };
}
const done = (r: ActResult) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};

export async function saveBankBalance(asOf: string, balance: string, note: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await recordBankBalance(r.who, asOf, balance, note));
}
export async function pasteStatement(csv: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await addStatement(r.who, csv));
}
export async function matchStatementLine(lineId: number, paymentId: number): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await matchLine(r.who, lineId, paymentId));
}
export async function explainStatementLine(lineId: number, note: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await noteLine(r.who, lineId, note));
}
export async function saveSupplierStatement(
  supplierId: string,
  periodEnd: string,
  balance: string,
  note: string,
): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r
    ? { ok: false, message: r.error }
    : done(await recordSupplierStatement(r.who, supplierId, periodEnd, balance, note));
}
export async function explainDifference(id: number, explanation: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await explainItem(r.who, id, explanation));
}
export async function signTheMonth(month: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await signMonth(r.who, month, r.owner));
}
/** The one correction for taxes posted before the split: drafted days as drafted, typed days as typed. */
export async function proposeOldTaxSplit(typed: TypedDay[]): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const v = await getViewer();
  return done(await proposeTaxCorrection(r.who, !!v && floorOn(v), typed));
}

// ---------------------------------------------------------------- money coming in

const PLATFORM_IDS: Platform[] = ['swiggy', 'zomato', 'district'];
const asPlatform = (p: string): Platform | null => (PLATFORM_IDS.includes(p as Platform) ? (p as Platform) : null);

/** A settlement file read and checked against the days still waiting; nothing is recorded yet. */
export async function readSettlementFile(fd: FormData): Promise<Awaited<ReturnType<typeof previewSettlementFile>>> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const file = fd.get('file');
  const channel = String(fd.get('channel') ?? '');
  if (!(file instanceof File) || !file.size) return { ok: false, message: 'Pick the file again.' };
  return previewSettlementFile(r.who, file, channel === 'card' || channel === 'upi' ? channel : null);
}
/** The settlements read from a file, each recorded on its own: one refused doesn't stop the others. */
export async function recordSettlements(batches: SettlementInput[]): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  if (!Array.isArray(batches) || !batches.length) return { ok: false, message: 'There is nothing to record.' };
  const refused: string[] = [];
  let done_ = 0;
  for (const b of batches) {
    const x = await recordSettlement(r.who, { ...b, source: 'file' });
    if (x.ok) done_++;
    else refused.push(`${b.reference}: ${x.message}`);
  }
  if (done_) revalidatePath('/', 'layout');
  if (!done_) return { ok: false, message: refused.join(' ') };
  return {
    ok: true,
    note: `${done_} ${done_ === 1 ? 'settlement' : 'settlements'} recorded${refused.length ? `. Not recorded: ${refused.join(' ')}` : ''}`,
  };
}
/** A settlement typed by hand: the days it clears, what arrived, the fee and the GST on it. */
export async function recordTypedSettlement(input: Parameters<typeof typedSettlement>[0]): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const s = typedSettlement(input);
  return typeof s === 'string' ? { ok: false, message: s } : done(await recordSettlement(r.who, s));
}
/** A platform's payout annexure read and checked order by order; nothing is recorded yet. */
export async function readPayoutFile(fd: FormData): Promise<Awaited<ReturnType<typeof previewPayoutFile>>> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const file = fd.get('file');
  const platform = asPlatform(String(fd.get('platform') ?? ''));
  if (!platform) return { ok: false, message: 'Pick Swiggy, Zomato or District.' };
  if (!(file instanceof File) || !file.size) return { ok: false, message: 'Pick the file again.' };
  return previewPayoutFile(r.who, file, platform);
}
export async function recordPlatformPayout(platform: string, payout: PayoutInput): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const p = asPlatform(platform);
  return p
    ? done(await recordPayout(r.who, p, payout, 'file'))
    : { ok: false, message: 'Pick Swiggy, Zomato or District.' };
}
export async function savePlatformTerms(
  platform: string,
  percent: string,
  from: string,
  note: string,
): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  const p = asPlatform(platform);
  return p
    ? done(await setPlatformTerms(r.who, p, percent, from, note))
    : { ok: false, message: 'Pick Swiggy, Zomato or District.' };
}
/** Money in on the bank statement, matched to the settlement or payout it is. */
export async function matchIncoming(lineId: number, kind: 'settlement' | 'payout', id: number): Promise<ActResult> {
  const r = await keeper();
  if ('error' in r) return { ok: false, message: r.error };
  if (kind !== 'settlement' && kind !== 'payout') return { ok: false, message: 'Pick what the line is again.' };
  return done(await matchMoneyIn(r.who, lineId, kind, id));
}

// ---------------------------------------------------------------- the month's reports (Phase 4)
export async function saveStockCount(month: string, counted: boolean, value: string, note: string): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r
    ? { ok: false, message: r.error }
    : done(await recordStockCount(r.who, month, { counted, value, note }));
}
export async function saveBillGst(input: {
  documentId: number;
  gstin: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
}): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await recordBillGst(r.who, input));
}
export async function saveInputCredit(claims: boolean): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await setInputCredit(r.who, claims));
}
export async function saveTallyLedgers(company: string, names: Record<string, string>): Promise<ActResult> {
  const r = await keeper();
  return 'error' in r ? { ok: false, message: r.error } : done(await saveTallyNames(r.who, company, names));
}
