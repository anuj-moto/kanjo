import { describe, expect, it } from 'vitest';
import type { Prefill } from '@kanjo/reader';
import { canContinue, initFlow, reducer, stepsFor, type Flow } from './state';

const start = () => initFlow({ key: '00000000-0000-4000-8000-000000000000', billDate: '2026-10-28' });
const saved = (url: string) => ({
  file: new File(['x'], 'p.jpg', { type: 'image/jpeg' }),
  url,
  upload: 'saved' as const,
});
const field = (value: string, mark: 'read' | 'unclear' = 'read') => ({ value, mark, snippet: value });
const reading = (supplierId: string | null): Prefill => ({
  supplier: field('AZADPUR FRESH VEG CO'),
  supplierId,
  invoiceNo: field('INV-4471'),
  billDate: field('2026-10-26'),
  lines: [
    {
      item: field('Tomatoes (basket)'),
      qty: field('20'),
      unitPrice: field('1,800'),
      amount: field('36,000', 'unclear'),
    },
  ],
  totals: [3_600_000, 3_600_000],
});
const run = (f: Flow, ...actions: Parameters<typeof reducer>[1][]) => actions.reduce(reducer, f);

describe('receiving a bill, step by step', () => {
  it('starts with the photos and won’t go on until both are kept', () => {
    let f = start();
    expect(f.step).toBe('photos');
    expect(canContinue('photos', f.draft)).toBe(false);
    f = run(
      f,
      { type: 'photo', kind: 'billPhoto', photo: saved('blob:a') },
      { type: 'photo', kind: 'goodsPhoto', photo: { ...saved('blob:b'), upload: 'saving' } },
    );
    expect(canContinue('photos', f.draft)).toBe(false);
    f = run(f, { type: 'photo-done', kind: 'goodsPhoto', url: 'blob:b', evidenceId: 2, documentId: 9 });
    expect(canContinue('photos', f.draft)).toBe(true);
    expect(f.draft.documentId).toBe(9);
  });
  it('ignores an upload answer for a photo that was already replaced', () => {
    const f = run(
      start(),
      { type: 'photo', kind: 'billPhoto', photo: { ...saved('blob:new'), upload: 'saving' } },
      { type: 'photo-done', kind: 'billPhoto', url: 'blob:old', evidenceId: 1 },
    );
    expect(f.draft.billPhoto?.upload).toBe('saving');
  });
  it('with a reading: fills the fields, locks the total, and skips the supplier step when the name matched', () => {
    let f = run(start(), { type: 'goto', step: 'total' }, { type: 'set', patch: { typedTotal: '36,000' } });
    f = run(f, { type: 'revealed', reader: 'on', reading: reading('veg') });
    expect(f.draft.totalLocked).toBe(true);
    expect(f.draft).toMatchObject({ supplierId: 'veg', invoiceNo: 'INV-4471', billDate: '2026-10-26' });
    expect(f.draft.lines[0]).toEqual({ item: 'Tomatoes (basket)', qty: '20', unitPrice: '1,800', amount: '36,000' });
    expect(stepsFor(f.draft)).toEqual(['photos', 'total', 'details', 'lines', 'review']);
    expect(f.step).toBe('details');
    expect(run(f, { type: 'back' }).step).toBe('total'); // back again shows the total, locked
  });
  it('with a reading whose supplier didn’t match: asks for the supplier', () => {
    const f = run(start(), { type: 'goto', step: 'total' }, { type: 'revealed', reader: 'on', reading: reading(null) });
    expect(f.step).toBe('supplier');
  });
  it('with the reader off or failed: every step, filled by hand', () => {
    const f = run(start(), { type: 'goto', step: 'total' }, { type: 'revealed', reader: 'off' });
    expect(stepsFor(f.draft)).toEqual(['photos', 'total', 'supplier', 'details', 'lines', 'review']);
    expect(f.draft.totalLocked).toBe(true);
    expect(f.draft.lines).toEqual([]);
  });
  it('a retake keeps the typed total but asks for a new bill photo and a new reading', () => {
    let f = run(
      start(),
      { type: 'photo', kind: 'billPhoto', photo: saved('blob:a') },
      { type: 'set', patch: { typedTotal: '36,000' } },
      { type: 'revealed', reader: 'on', reading: reading('veg') },
    );
    f = run(f, { type: 'retake' });
    expect(f.step).toBe('photos');
    expect(f.draft).toMatchObject({ billPhoto: null, revealed: false, totalLocked: true, typedTotal: '36,000' });
  });
  it('against an expected order: the order gives the supplier, and the supplier step drops out', () => {
    const f = run(start(), { type: 'order', order: { orderId: 7, supplierId: 'veg' } });
    expect(f.draft).toMatchObject({ orderId: 7, supplierId: 'veg' });
    expect(stepsFor(f.draft)).toEqual(['photos', 'total', 'details', 'lines', 'review']);
    const off = run(f, { type: 'goto', step: 'total' }, { type: 'revealed', reader: 'off' });
    expect(off.step).toBe('details');
  });
  it('a reading naming another supplier doesn’t replace the order’s supplier', () => {
    const f = run(
      start(),
      { type: 'order', order: { orderId: 7, supplierId: 'veg' } },
      { type: 'goto', step: 'total' },
      { type: 'revealed', reader: 'on', reading: reading('fish') },
    );
    expect(f.draft).toMatchObject({ supplierId: 'veg', supplierFromReading: false, invoiceNo: 'INV-4471' });
  });
  it('“not this one” drops the order and the supplier it gave', () => {
    const f = run(start(), { type: 'order', order: { orderId: 7, supplierId: 'veg' } }, { type: 'order', order: null });
    expect(f.draft).toMatchObject({ orderId: null, supplierId: null });
    expect(stepsFor(f.draft)).toContain('supplier');
  });
});
