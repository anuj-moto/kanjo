import { describe, expect, it } from 'vitest';
import { inr, kobo, parseStatementCsv, purchasesSheet, sheetCsv } from '../src';

describe('the accountant’s purchases sheet', () => {
  it('credit first, then cash, then the three totals, in the old sheet’s columns, in Indian grouping', () => {
    const s = purchasesSheet([
      { day: '2026-10-26', description: 'Bandra supermarket receipt', amount: inr(42_300), mode: 'cash', remarks: '' },
      {
        day: '2026-10-26',
        description: 'Fresh Farm Vegetables INV-4471',
        amount: inr(86_500),
        mode: 'credit',
        remarks: '',
      },
      {
        day: '2026-10-27',
        description: 'Fresh Farm Vegetables INV-4478',
        amount: inr(12_400),
        mode: 'credit',
        remarks: 'Late, for 26 Oct',
      },
    ]);
    expect(s.rows.map((r) => r.description)).toEqual([
      'Fresh Farm Vegetables INV-4471',
      'Fresh Farm Vegetables INV-4478',
      'Bandra supermarket receipt',
      'TOTAL CREDIT',
      'TOTAL CASH',
      'TOTAL PURCHASE',
    ]);
    expect(s.rows.slice(-3).map((r) => r.amount)).toEqual(['98,900', '42,300', '1,41,200']);
    expect(sheetCsv(s.rows).split('\n')[0]).toBe('DAY,DESCRIPTION,AMOUNT,REMARKS');
    expect(sheetCsv(s.rows).split('\n')[1]).toBe('26/10/2026,Fresh Farm Vegetables INV-4471,"86,500",');
    expect(sheetCsv(s.rows).split('\n')[2]).toBe(
      '27/10/2026,Fresh Farm Vegetables INV-4478,"12,400","Late, for 26 Oct"',
    );
  });
  it('shows paise only when there are some, without the rupee sign', () => {
    const s = purchasesSheet([
      { day: '2026-10-28', description: 'Dry store', amount: kobo(12_345_650), mode: 'credit', remarks: '' },
    ]);
    expect(s.rows[0]!.amount).toBe('1,23,456.50');
    expect(s.rows.at(-1)!.amount).toBe('1,23,456.50');
  });
});

describe('reading a bank statement', () => {
  it('reads dates either way round, money out as negative, and keeps what it can’t read', () => {
    const r = parseStatementCsv(
      'Date,Description,Amount,Reference\n02/11/2026,NEFT to Konkan Coast Seafood,"-70,500",NEFT-2\n2026-11-03,Card settlement,"51,678",CS-1026\n04/11/2026,Cash deposit,"1,23,456.50",DEP-7\nnot a line',
    );
    expect(r.lines).toEqual([
      { date: '2026-11-02', description: 'NEFT to Konkan Coast Seafood', amount: -inr(70_500), reference: 'NEFT-2' },
      { date: '2026-11-03', description: 'Card settlement', amount: inr(51_678), reference: 'CS-1026' },
      { date: '2026-11-04', description: 'Cash deposit', amount: kobo(12_345_650), reference: 'DEP-7' },
    ]);
    expect(r.unread).toEqual(['not a line']);
  });
});
