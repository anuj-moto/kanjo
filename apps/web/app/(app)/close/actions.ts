'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { floorOn, getViewer, has, type Role } from '@/server/session';
import {
  type ActResult,
  type CountResult,
  type FileReading,
  type ReportInput,
  approveCash,
  buildReport,
  closeDay,
  countCash,
  explainCash,
  explainVoid,
  payTips,
  readPosFile,
  recordBanking,
  recordSlip,
  saveReport,
  settle,
  settleUpi,
  splitReport,
} from '@/server/close';

async function acting(
  roles: Role[],
  refused: string,
): Promise<{ who: { personId: string; outletId: string }; floor: boolean } | { error: string }> {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  if (v.readOnly) return { error: 'You are viewing as someone else, so nothing can be changed.' };
  if (!has(v, ...roles)) return { error: refused };
  return { who: { personId: v.signedIn.id, outletId: v.outlet.id }, floor: floorOn(v) };
}
const gm = () => acting(['gm', 'owner'], 'Only the GM or the owner closes the day.');
const done = <T extends { ok: boolean }>(r: T) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};

/** The report's figures, and the uploaded file if there is one: sent as a form so the file travels with them. */
export async function saveSalesReport(fd: FormData): Promise<ActResult> {
  const r = await gm();
  if ('error' in r) return { ok: false, message: r.error };
  let input: ReportInput;
  try {
    input = JSON.parse(String(fd.get('input') ?? '')) as ReportInput;
  } catch {
    return { ok: false, message: 'Fill the report in again.' };
  }
  const date = String(fd.get('date') ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Pick the day again.' };
  const file = fd.get('file');
  const emailId = Number(fd.get('emailId') ?? '') || null;
  return done(await saveReport(r.who, date, input, file instanceof File && file.size ? file : null, emailId));
}

/** A floor outlet's report, built from the day's paid bills (again, when a bill was paid or reopened since). */
export async function buildSalesReport(date: string): Promise<ActResult> {
  const r = await gm();
  if ('error' in r) return { ok: false, message: r.error };
  if (!r.floor)
    return { ok: false, message: 'This outlet’s sales come from its POS report. Enter the report instead.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Pick the day again.' };
  return done(await buildReport(r.who, date));
}

/**
 * A report saved before the tax split, split before the close: typed (CGST, SGST, VAT, service charge and UPI), or at a
 * floor outlet taken from the bills (split null).
 */
export async function splitSalesReport(
  date: string,
  split: { cgst: string; sgst: string; vat: string; service: string; upi: string } | null,
): Promise<ActResult> {
  const r = await gm();
  if ('error' in r) return { ok: false, message: r.error };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Pick the day again.' };
  return done(await splitReport(r.who, date, r.floor ? null : split));
}

export async function readUploadedReport(fd: FormData): Promise<FileReading> {
  const r = await gm();
  if ('error' in r) return { ok: false, message: r.error };
  const file = fd.get('file');
  return file instanceof File ? readPosFile(file) : { ok: false, message: 'Pick the file again.' };
}
export async function giveVoidReason(voidId: number, reason: string): Promise<ActResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await explainVoid(r.who, voidId, reason));
}
export async function saveSlip(date: string, total: string): Promise<ActResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await recordSlip(r.who, date, total));
}
export async function saveBanking(date: string, amount: string, reference: string): Promise<ActResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await recordBanking(r.who, date, amount, reference));
}
export async function saveCount(date: string, counted: string): Promise<CountResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await countCash(r.who, date, counted));
}
export async function saveCashNote(date: string, note: string): Promise<ActResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await explainCash(r.who, date, note));
}
export async function approveCashDifference(date: string): Promise<ActResult> {
  const r = await acting(['owner'], 'Only the owner approves a cash difference this size.');
  return 'error' in r ? { ok: false, message: r.error } : done(await approveCash(r.who, date));
}
export async function closeTheDay(date: string): Promise<ActResult> {
  const r = await gm();
  return 'error' in r ? { ok: false, message: r.error } : done(await closeDay(r.who, date, r.floor));
}
/** Tips paid to staff from the cash counter (a floor outlet's GM or owner), with the form's key so a retry is recorded once. */
export async function payOutTips(amount: string, note: string, key: string): Promise<ActResult> {
  const r = await acting(['gm', 'owner'], 'Only the GM or the owner pays out tips.');
  if ('error' in r) return { ok: false, message: r.error };
  if (!r.floor) return { ok: false, message: 'This outlet doesn’t run tables, so it has no tips to pay out.' };
  return done(await payTips(r.who, amount, note, key));
}
export async function enterSettlement(
  date: string,
  received: string,
  fees: string,
  reference: string,
): Promise<ActResult> {
  const r = await acting(['accountant', 'owner'], 'Only the accountant or the owner enters settlements.');
  return 'error' in r ? { ok: false, message: r.error } : done(await settle(r.who, date, received, fees, reference));
}
/** A day's UPI money arriving in the bank, less any fees. */
export async function enterUpiSettlement(
  date: string,
  received: string,
  fees: string,
  reference: string,
): Promise<ActResult> {
  const r = await acting(['accountant', 'owner'], 'Only the accountant or the owner enters settlements.');
  return 'error' in r ? { ok: false, message: r.error } : done(await settleUpi(r.who, date, received, fees, reference));
}
