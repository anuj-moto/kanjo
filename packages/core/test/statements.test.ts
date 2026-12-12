import { describe, expect, it } from 'vitest';
import {
  balanceSheet,
  balanceSheetTable,
  financialYearStart,
  gstr1,
  gstr1Table,
  placeOfSupply,
  tableCsv,
  type BookLine,
} from '../src';

const dr = (account_code: string, rupees: number): BookLine => ({
  account_code,
  debit_kobo: Math.round(rupees * 100),
  credit_kobo: 0,
});
const cr = (account_code: string, rupees: number): BookLine => ({
  account_code,
  debit_kobo: 0,
  credit_kobo: Math.round(rupees * 100),
});
const R = (rupees: number) => Math.round(rupees * 100);
const month = { from: '2026-11-01', to: '2026-11-30', gstin: '27AAAAA0000A1Z5' };

describe('GSTR-1', () => {
  it('puts a plain 5% day in table 7 at its net sales and service charge, within the state', () => {
    // Food ₹10,000 less ₹500 discount, ₹500 service charge: taxable ₹10,000, GST ₹500.
    const day = [
      dr('1000', 10_500),
      cr('4000', 10_000),
      dr('4900', 500),
      cr('4100', 500),
      cr('2310', 250),
      cr('2320', 250),
    ];
    const g = gstr1({
      ...month,
      days: [{ date: '2026-11-02', lines: day }],
      bills: [{ date: '2026-11-02', bills: 42 }],
    });
    expect(g.placeOfSupply).toBe('27-Maharashtra');
    expect(g.b2c).toEqual([{ rate: 5, taxable: R(10_000), cgst: R(250), sgst: R(250) }]);
    expect(g.hsn[0]).toMatchObject({ sac: '996331', rate: 5, total: R(10_500) });
    expect(g.documents).toEqual({ bills: 42, daysWithoutCount: 0 });
    expect(g.nonGst).toBe(0);
    expect(g.platforms).toEqual([]);
  });

  it('takes platform orders out of table 7 into table 14 at their value before tax', () => {
    // Dine-in ₹10,000 + Swiggy ₹2,000, both at 5%; Swiggy owes what its guests paid, ₹2,100.
    const day = [dr('1000', 10_500), dr('1110', 2_100), cr('4000', 12_000), cr('2310', 300), cr('2320', 300)];
    const g = gstr1({ ...month, days: [{ date: '2026-11-03', lines: day }], bills: [] });
    expect(g.platforms).toEqual([{ name: 'Swiggy', account: '1110', value: R(2_100), taxable: R(2_000) }]);
    expect(g.b2c).toEqual([{ rate: 5, taxable: R(10_000), cgst: R(250), sgst: R(250) }]);
    expect(g.documents.daysWithoutCount).toBe(1);
  });

  it('keeps liquor (under VAT) out of GST: its sales go to table 8', () => {
    // Food ₹10,000 at 5% GST, liquor ₹4,000 with ₹800 VAT.
    const day = [dr('1000', 15_300), cr('4000', 14_000), cr('2310', 250), cr('2320', 250), cr('2330', 800)];
    const plain = [dr('1000', 2_100), cr('4000', 2_000), cr('2310', 50), cr('2320', 50)];
    const g = gstr1({
      ...month,
      days: [
        { date: '2026-11-04', lines: day },
        { date: '2026-11-05', lines: plain },
      ],
      bills: [],
    });
    expect(g.b2c).toEqual([{ rate: 5, taxable: R(12_000), cgst: R(300), sgst: R(300) }]);
    expect(g.nonGst).toBe(R(4_000));
  });

  it('reads an 18% outlet as 18%', () => {
    const day = [dr('1000', 11_800), cr('4000', 10_000), cr('2310', 900), cr('2320', 900)];
    expect(gstr1({ ...month, days: [{ date: '2026-11-06', lines: day }], bills: [] }).b2c[0]!.rate).toBe(18);
  });

  it('says so when the outlet has no GSTIN, and makes a file with every table', () => {
    const day = [dr('1000', 1_050), cr('4000', 1_000), cr('2310', 25), cr('2320', 25)];
    const g = gstr1({
      ...month,
      gstin: null,
      days: [{ date: '2026-11-02', lines: day }],
      bills: [{ date: '2026-11-02', bills: 3 }],
    });
    expect(g.placeOfSupply).toBeNull();
    expect(g.notes[0]).toMatch(/No GSTIN/);
    const csv = tableCsv(gstr1Table(g));
    expect(csv.split('\n')[0]).toBe('Table,Line,Place of supply,Rate %,Taxable value,IGST,CGST,SGST,Cess,Count');
    expect(csv).toMatch(/^7,"?B2C/m);
    expect(csv).toMatch(/^12,"?HSN summary/m);
    expect(csv).toMatch(/^13,Documents issued/m);
  });

  it('names the state from the GSTIN', () => {
    expect(placeOfSupply('29ABCDE1234F1Z5')).toBe('29-Karnataka');
    expect(placeOfSupply('XX')).toBeNull();
  });
});

describe('balance sheet', () => {
  it('starts the financial year on 1 April', () => {
    expect(financialYearStart('2026-11-30')).toBe('2026-04-01');
    expect(financialYearStart('2027-02-28')).toBe('2026-04-01');
    expect(financialYearStart('2026-04-01')).toBe('2026-04-01');
  });

  it('balances: assets equal liabilities, equity and the profit, split at the financial year', () => {
    const bal = (account_code: string, debit: number, credit: number) => ({
      account_code,
      debit_kobo: R(debit),
      credit_kobo: R(credit),
    });
    // Before 1 April: capital ₹50,000 in the bank, ₹5,000 profit (sales 8,000, purchases 3,000).
    const beforeYear = [bal('1020', 55_000, 0), bal('3000', 0, 50_000), bal('4000', 0, 8_000), bal('5000', 3_000, 0)];
    // At the month's end: more sales and costs this year, a supplier owed ₹2,000, GST owed ₹500.
    const closing = [
      bal('1000', 4_000, 0),
      bal('1020', 60_500, 0),
      bal('1200', 1_000, 0),
      bal('2000', 0, 2_000),
      bal('2310', 0, 250),
      bal('2320', 0, 250),
      bal('3000', 0, 50_000),
      bal('4000', 0, 20_000),
      bal('5000', 6_000, 0),
      bal('6400', 1_000, 0),
    ];
    const s = balanceSheet({ closing, beforeYear, asOf: '2026-11-30' });
    expect(s.totals.assets).toBe(R(65_500));
    expect(s.totals.liabilities).toBe(R(2_500));
    expect(s.earlierProfit).toBe(R(5_000));
    expect(s.yearProfit).toBe(R(8_000));
    expect(s.totals.equity).toBe(R(63_000));
    expect(s.difference).toBe(0);
    const csv = tableCsv(balanceSheetTable(s));
    expect(csv).toMatch(/Total assets,,,65500\.00/);
    expect(csv).toMatch(/Total liabilities and equity,,,65500\.00/);
    // Schedule III: grouped by what each line is, ledgers by name and never by our internal account number.
    expect(csv.split('\n')[0]).toBe('Section,Particulars,Ledger,Ledger amount,Amount');
    expect(csv).toMatch(/Cash and cash equivalents,/);
    expect(csv).not.toMatch(/(^|\n)\s*,?1\d{3},/);
    expect(csv.indexOf('Equity and liabilities')).toBeLessThan(csv.indexOf('Current assets'));
    expect(csv).not.toMatch(/Out of balance/);
  });
});
