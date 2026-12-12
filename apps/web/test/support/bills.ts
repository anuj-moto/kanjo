import { afterAll, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { addBillPhoto, revealBill, submitBill } from '../../app/(app)/receive/actions';
import { calendarDate } from '../../server/dates';
import type { SubmitInput } from '../../server/receive';
import { as, settle } from './next';
import { photo } from './photos';
import type { Person } from './world';

// Receiving a bill the way the receive screen does: bill photo, goods photo, the total typed from the paper, then the
// details. Amounts are whole rupees.

export interface BillSpec {
  by: Person;
  supplierId: string;
  invoice?: string;
  lines: [item: string, qty: number, price: number][];
  mode?: 'credit' | 'cash';
  orderId?: number | null;
  billDate?: string;
  typedTotal?: number; // what's typed from the paper, when it differs from the lines
  photos?: ('bill_photo' | 'goods_photo')[];
  extra?: Partial<SubmitInput>;
}

export const totalOf = (lines: BillSpec['lines']) => lines.reduce((t, [, q, p]) => t + q * p, 0);

/** Takes the photos and types the total; returns the draft bill's id, ready for its details. */
export async function startBill(s: Pick<BillSpec, 'by' | 'photos' | 'lines' | 'typedTotal'>) {
  await as(s.by);
  const key = randomUUID();
  let documentId = 0;
  for (const kind of s.photos ?? ['bill_photo', 'goods_photo']) {
    const fd = new FormData();
    fd.set('photo', photo(`${kind}.png`));
    fd.set('kind', kind);
    fd.set('docKey', key);
    const r = await addBillPhoto(fd);
    if (!r.ok) throw new Error(`photo refused: ${r.message}`);
    documentId = r.documentId;
  }
  await settle(); // Claude's readings, when the reader is on
  const revealed = await revealBill(documentId, String(s.typedTotal ?? totalOf(s.lines)));
  return { documentId, revealed };
}

export async function receiveBill(s: BillSpec) {
  const { documentId, revealed } = await startBill(s);
  const result = await submitBill(detailsFor(s, documentId));
  return { documentId, revealed, result };
}

export const detailsFor = (s: BillSpec, documentId: number): SubmitInput => ({
  documentId,
  supplierId: s.supplierId,
  invoiceNo: s.invoice ?? `INV-${randomUUID().slice(0, 8)}`,
  noInvoiceNo: false,
  billDate: s.billDate ?? calendarDate(),
  mode: s.mode ?? 'credit',
  orderId: s.orderId ?? null,
  lines: s.lines.map(([item, qty, price]) => ({
    item,
    qty: String(qty),
    unitPrice: String(price),
    amount: String(qty * price),
  })),
  ...s.extra,
});

/** Runs a block with the bill reader switched off, as when no Claude key is set. */
export async function withoutClaude<T>(run: () => Promise<T>): Promise<T> {
  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    return await run();
  } finally {
    process.env.ANTHROPIC_API_KEY = key;
  }
}

/** For a whole scenario file where people type bills in: the reader is off, as with no Claude key, and back on after. */
export function readerOffInThisFile() {
  let key: string | undefined;
  beforeAll(() => {
    key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });
  afterAll(() => {
    process.env.ANTHROPIC_API_KEY = key;
  });
}
