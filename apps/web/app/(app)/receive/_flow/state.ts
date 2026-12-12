import type { Check } from '@kanjo/core';
import type { Prefill } from '@kanjo/reader';
import type { ReceiveResult } from '@/server/receive';
import { type LineInput, kobo, lineIssue, usedLines } from '@/components/kanjo/bill/lines';

// Receiving a bill, one decision per screen, like a bank transfer. Photos come first and are stored as they are
// taken; the total is typed from the paper before Claude's reading is shown, then locks; the reading fills the rest.
// The photo files live here too: the file inputs unmount between steps.

export type Step = 'photos' | 'total' | 'supplier' | 'details' | 'lines' | 'review';
export const ALL_STEPS: Step[] = ['photos', 'total', 'supplier', 'details', 'lines', 'review'];
export const isStep = (s: string | null): s is Step => !!s && (ALL_STEPS as string[]).includes(s);

/** A delivery expected today: an approved order, or a standing one, with where it stands. */
export interface ExpectedItem {
  orderId: number;
  supplierId: string;
  supplierName: string;
  standing: boolean;
  total: number;
  priced: boolean;
  status: 'expected' | 'received' | 'didnt_come';
  items: string;
  note: string | null;
}

export interface Photo {
  file: File;
  url: string;
  upload: 'saving' | 'saved' | 'failed';
  error?: string;
  evidenceId?: number;
}
export type PhotoKind = 'billPhoto' | 'goodsPhoto';
export interface Draft {
  documentId: number | null;
  billPhoto: Photo | null;
  goodsPhoto: Photo | null;
  typedTotal: string;
  totalLocked: boolean; // once the reading has been shown, the typed total can't change
  revealed: boolean; // the reading for the current bill photo has been shown
  reader: 'on' | 'off' | 'failed' | null;
  readerNote: string | null;
  reading: Prefill | null;
  orderId: number | null; // received against this expected order: its supplier stands, and the supplier step is skipped
  supplierId: string | null;
  supplierFromReading: boolean; // matched from the printed name, so the supplier step is skipped
  mode: 'credit' | 'cash' | null;
  invoiceNo: string;
  noInvoiceNo: boolean;
  billDate: string;
  lines: LineInput[];
}
export interface Flow {
  step: Step;
  returnTo: Step | null;
  draft: Draft;
  key: string;
  result: ReceiveResult | null;
  banner: string | null;
}

export type Action =
  | { type: 'goto'; step: Step; returnTo?: Step | null }
  | { type: 'sync'; step: Step } // the browser's back or forward button moved the address
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'set'; patch: Partial<Draft> }
  | { type: 'photo'; kind: PhotoKind; photo: Photo }
  | { type: 'photo-done'; kind: PhotoKind; url: string; evidenceId?: number; documentId?: number; error?: string }
  | { type: 'revealed'; reader: 'on' | 'off' | 'failed'; reading?: Prefill; note?: string }
  | { type: 'order'; order: { orderId: number; supplierId: string } | null }
  | { type: 'retake' }
  | { type: 'banner'; message: string | null }
  | { type: 'result'; result: ReceiveResult }
  | { type: 'reset'; key: string; billDate: string };

export const initFlow = ({ key, billDate }: { key: string; billDate: string }): Flow => ({
  step: 'photos',
  returnTo: null,
  key,
  result: null,
  banner: null,
  draft: {
    documentId: null,
    billPhoto: null,
    goodsPhoto: null,
    typedTotal: '',
    totalLocked: false,
    revealed: false,
    reader: null,
    readerNote: null,
    reading: null,
    orderId: null,
    supplierId: null,
    supplierFromReading: false,
    mode: null,
    invoiceNo: '',
    noInvoiceNo: false,
    billDate,
    lines: [],
  },
});

/** The steps this bill needs: the supplier step drops out when an order or the reading already gave the supplier. */
export const stepsFor = (d: Draft): Step[] =>
  ALL_STEPS.filter((s) => !(s === 'supplier' && (d.orderId !== null || (d.revealed && d.supplierFromReading))));
const after = (d: Draft, step: Step) =>
  stepsFor(d).find((s) => ALL_STEPS.indexOf(s) > ALL_STEPS.indexOf(step)) ?? 'review';
const before = (d: Draft, step: Step) =>
  [...stepsFor(d)].reverse().find((s) => ALL_STEPS.indexOf(s) < ALL_STEPS.indexOf(step)) ?? 'photos';

/** Pure: object URLs are revoked by whoever replaces or drops a photo, not here. */
export function reducer(f: Flow, a: Action): Flow {
  const d = f.draft;
  switch (a.type) {
    case 'goto':
      return { ...f, step: a.step, returnTo: a.returnTo ?? null, result: null, banner: null };
    case 'sync':
      return a.step === f.step ? f : { ...f, step: a.step, returnTo: null, result: null, banner: null };
    case 'next':
      if (f.returnTo) return { ...f, step: f.returnTo, returnTo: null, banner: null };
      return { ...f, step: after(d, f.step), banner: null };
    case 'back':
      return { ...f, step: before(d, f.step), returnTo: null, result: null, banner: null };
    case 'set':
      return { ...f, draft: { ...d, ...a.patch } };
    case 'photo':
      return { ...f, draft: { ...d, [a.kind]: a.photo } };
    case 'photo-done': {
      const p = d[a.kind];
      if (!p || p.url !== a.url) return f; // a newer photo replaced it while this one was sending
      const photo: Photo = a.error
        ? { ...p, upload: 'failed', error: a.error }
        : { ...p, upload: 'saved', ...(a.evidenceId ? { evidenceId: a.evidenceId } : {}) };
      return { ...f, draft: { ...d, [a.kind]: photo, documentId: a.documentId ?? d.documentId } };
    }
    case 'revealed': {
      const r = a.reading;
      const filled: Partial<Draft> = r
        ? {
            reading: r,
            // The order's supplier stands; a different printed name shows up as a change after reading, for the GM.
            supplierId: d.orderId !== null ? d.supplierId : (r.supplierId ?? d.supplierId),
            supplierFromReading: d.orderId === null && !!r.supplierId,
            invoiceNo: r.invoiceNo.mark === 'absent' ? '' : r.invoiceNo.value,
            noInvoiceNo: r.invoiceNo.mark === 'absent',
            billDate: r.billDate.value || d.billDate,
            lines: r.lines.map((l) => ({
              item: l.item.value,
              qty: l.qty.value,
              unitPrice: l.unitPrice.value,
              amount: l.amount.value,
            })),
          }
        : { reading: null, supplierFromReading: false };
      const draft = {
        ...d,
        ...filled,
        revealed: true,
        totalLocked: true,
        reader: a.reader,
        readerNote: a.note ?? null,
      };
      return { ...f, draft, step: after(draft, 'total'), returnTo: null, banner: null };
    }
    case 'order':
      return {
        ...f,
        draft: {
          ...d,
          orderId: a.order?.orderId ?? null,
          supplierId: a.order ? a.order.supplierId : d.orderId !== null ? null : d.supplierId,
        },
      };
    case 'retake':
      return {
        ...f,
        step: 'photos',
        returnTo: null,
        result: null,
        banner: null,
        draft: { ...d, billPhoto: null, revealed: false },
      };
    case 'banner':
      return { ...f, banner: a.message };
    case 'result':
      return { ...f, result: a.result, banner: a.result.kind === 'invalid' ? a.result.message : null };
    case 'reset':
      return initFlow(a);
  }
}

export function canContinue(step: Step, d: Draft): boolean {
  switch (step) {
    case 'photos':
      return d.billPhoto?.upload === 'saved' && d.goodsPhoto?.upload === 'saved';
    case 'total':
      return d.totalLocked || kobo(d.typedTotal) !== null;
    case 'supplier':
      return !!d.supplierId;
    case 'details':
      return !!d.mode && (d.noInvoiceNo || !!d.invoiceNo.trim()) && !!d.billDate;
    case 'lines':
      return usedLines(d.lines).every((l) => lineIssue(l) === null);
    case 'review':
      return true;
  }
}

/** Where "Fix it" takes the person for a check that didn't pass and wasn't sent on. */
export function fixStepFor(c: Check, d: Draft): Step {
  const detail = (c.detail ?? '').toLowerCase();
  if (c.code === 'C') {
    if (detail.includes('supplier')) return 'supplier';
    if (detail.includes('photo')) return 'photos';
    return 'details';
  }
  if (c.code === 'A') return usedLines(d.lines).length ? 'lines' : 'details';
  if (c.code === 'P') return detail.includes('date') || detail.includes('days old') ? 'details' : 'lines';
  return 'details';
}
