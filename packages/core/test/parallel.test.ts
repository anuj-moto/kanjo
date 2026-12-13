import { describe, expect, it } from 'vitest';
import { cleanStreak, inr, parseOldSheet, purchasesSheet, replaySheet, sheetCsv, totalsByDay } from '../src';

// The old purchases sheet as the accountant keeps it, amounts in Indian grouping.
const SHEET = `DAY,DESCRIPTION,AMOUNT,REMARKS
26/10/2026,Fresh Farm Vegetables INV-4471,"86,500",
26/10/2026,Konkan Coast Seafood KCS-2291,"1,76,000",
27/10/2026,Fresh Farm Vegetables INV-4478,"12,400",Late
26/10/2026,Bandra supermarket receipt,"42,300",
,TOTAL CREDIT,"2,74,900",
,TOTAL CASH,"42,300",
,TOTAL PURCHASE,"3,17,200",`;
const known = [
  { supplierId: 'veg', name: 'Fresh Farm Vegetables' },
  { supplierId: 'fish', name: 'Konkan Coast Seafood' },
];

describe('reading the old purchases sheet', () => {
  it('tells credit from cash by the TOTAL CREDIT line when there are no headings', () => {
    const s = parseOldSheet(SHEET);
    expect(s.problems).toEqual([]);
    expect(s.lines.map((l) => l.mode)).toEqual(['credit', 'credit', 'credit', 'cash']);
    expect(totalsByDay(s.lines).get('2026-10-26')).toEqual({ credit: inr(2_62_500), cash: inr(42_300) });
  });
  it('uses CREDIT and CASH headings when the sheet has them, and says when totals don’t add up', () => {
    const s = parseOldSheet(
      'CREDIT,,,\n26/10/2026,Fresh Farm Vegetables INV-4471,86500,\nCASH,,,\n26/10/2026,Bandra supermarket,42300,\n,TOTAL CREDIT,90000,',
    );
    expect(s.lines.map((l) => l.mode)).toEqual(['credit', 'cash']);
    expect(s.problems[0]).toMatch(/Credit rows add up to 86500/);
  });
  it('reads back what the app exports', () => {
    const exported = sheetCsv(
      purchasesSheet([
        {
          day: '2026-10-26',
          description: 'Fresh Farm Vegetables INV-4471',
          amount: inr(86_500),
          mode: 'credit',
          remarks: '',
        },
        { day: '2026-10-26', description: 'Bandra supermarket', amount: inr(42_300), mode: 'cash', remarks: '' },
      ]).rows,
    );
    expect(parseOldSheet(exported).totals).toEqual({ credit: inr(86_500), cash: inr(42_300), purchase: inr(1_28_800) });
  });
});

describe('the parallel run', () => {
  it('replays the sheet through the posting rules and lands on its totals', () => {
    const r = replaySheet(parseOldSheet(SHEET), known);
    expect(r.ledger).toEqual({ credit: inr(2_74_900), cash: inr(42_300), purchase: inr(3_17_200), balanced: true });
    expect(r.agrees).toBe(true);
    expect(r.bySupplier.find((b) => b.supplierId === 'veg')?.amount).toBe(inr(98_900));
    expect(r.unmatched).toEqual([]);
  });
  it('lists credit rows whose supplier it can’t find', () => {
    expect(replaySheet(parseOldSheet('CREDIT,,,\n26/10/2026,Mumbai Market,1000,'), known).unmatched).toEqual([
      'Mumbai Market',
    ]);
  });
  it('counts clean days back from the latest, stopping at the first difference', () => {
    expect(
      cleanStreak([
        { day: '2026-10-01', clean: true },
        { day: '2026-10-02', clean: false },
        { day: '2026-10-03', clean: true },
        { day: '2026-10-04', clean: true },
      ]),
    ).toBe(2);
  });
});
