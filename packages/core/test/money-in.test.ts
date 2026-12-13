import { describe, expect, it } from 'vitest';
import {
  ageing,
  allocateOldest,
  assertBalanced,
  cellDate,
  cellMoney,
  channelProblems,
  closeGates,
  csvTable,
  inr,
  kobo,
  missingDays,
  parsePosText,
  paymentSplit,
  payoutChecks,
  platformPayout,
  readGross,
  readPayoutFile,
  readSettlementFile,
  salesDay,
  settlementBatch,
  tableToText,
  type CloseState,
} from '../src';

const B = { outletId: 'o', businessDate: '2026-12-07', idempotencyKey: 'k' };

// A Petpooja-style day-end summary exported to a spreadsheet: the sales by order type, then the payments, with the
// platforms' orders among them. (Layout to be confirmed against a real export.)
const PETPOOJA = tableToText([
  ['Petpooja', 'Day End Summary'],
  ['Restaurant', 'Saffron & Salt - Bandra'],
  ['Date', '07/12/2026'],
  ['Printed on', '08/12/2026 01:12'],
  ['Gross sales', '1,05,000.00'],
  ['Total Discount', '5,000.00'],
  ['CGST @ 2.5%', '2,380.95'],
  ['SGST @ 2.5%', '2,380.95'],
  ['No. of Bills', '80'],
  ['PAX', '120'],
  ['Order Type'],
  ['Dine In', '50', '60,000.00'],
  ['Pick Up', '5', '4,000.00'],
  ['Swiggy', '15', '21,000.00'],
  ['Zomato', '10', '15,000.00'],
  ['Payment Type'],
  ['Cash', '20,000.00'],
  ['Card', '30,000.00'],
  ['UPI', '14,000.00'],
  ['Swiggy', '21,000.00'],
  ['Zomato', '15,000.00'],
  ['Delivery charges', '0.00'],
]);

describe('reading a POS report: profiles, the report date, channels and platforms', () => {
  const p = parsePosText(PETPOOJA);
  it('recognises Petpooja and says so in the parser version', () => {
    expect(p.profile).toBe('petpooja');
    expect(p.parser).toBe('pos-generic@5+petpooja@1');
  });
  it('reads the day the report is for, not the day it was printed', () => {
    expect(p.reportDate).toBe('2026-12-07');
    expect(p.dateRange).toBeNull();
  });
  it('reads the channels with their orders, and what each platform owes as a payment', () => {
    expect(p.channels).toEqual({
      dine_in: { sales: inr(60_000), orders: 50 },
      takeaway: { sales: inr(4_000), orders: 5 },
      swiggy: { sales: inr(21_000), orders: 15 },
      zomato: { sales: inr(15_000), orders: 10 },
    });
    expect(p.fields).toMatchObject({
      gross: inr(1_05_000),
      discounts: inr(5_000),
      bills: 80,
      covers: 120,
      cash: inr(20_000),
      card: inr(30_000),
      transfer: inr(14_000),
      upi: inr(14_000),
      swiggy: inr(21_000),
      zomato: inr(15_000),
    });
    expect(p.unplaced).toContain('Delivery charges 0.00');
  });
  it('the payments, platforms included, add up to the bills, and the channels agree', () => {
    expect(paymentSplit(p.fields)).toBe(inr(1_00_000));
    expect(readGross(p.fields)).not.toBeNull();
    expect(channelProblems({ ...p.fields, channels: p.channels })).toEqual([]);
  });
  it('a report covering two days is a range, never one day', () => {
    const r = parsePosText('Sales report 01/12/2026 to 07/12/2026\nGross sales 1,000.00');
    expect(r.reportDate).toBeNull();
    expect(r.dateRange).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(parsePosText('Business date: 7 Dec 2026').reportDate).toBe('2026-12-07');
    // An Excel export whose date is a date cell (midnight UTC, as Excel keeps days), and numbers kept as numbers.
    const excel = tableToText([
      ['Date', new Date(Date.UTC(2026, 11, 7))],
      ['Gross sales', 105000],
      ['Synced', true],
    ]);
    expect(excel).toBe('Date  2026-12-07\nGross sales  105000\nSynced');
    expect(parsePosText(excel).reportDate).toBe('2026-12-07');
    expect(parsePosText('Date 2026-12-07').reportDate).toBe('2026-12-07');
  });
  it("a platform's channel line, with no payment line for it, is what it owes", () => {
    const r = parsePosText('Order type\nSwiggy 4 2,000.00\nDine in 6,000.00');
    expect(r.fields.swiggy).toBe(inr(2_000));
    expect(r.channels).toEqual({
      swiggy: { sales: inr(2_000), orders: 4 },
      dine_in: { sales: inr(6_000), orders: null },
    });
  });
});

describe('the channels gate', () => {
  const report = { ...parsePosText(PETPOOJA).fields, channels: parsePosText(PETPOOJA).channels };
  const ready: CloseState = {
    report,
    voidsUnexplained: 0,
    slipTotal: inr(30_000),
    counted: true,
    cashDifference: 0,
    cashNote: false,
    cashApproved: false,
    openExceptions: 0,
    deliveriesOpen: 0,
  };
  it('shows only when the report gives channels, and passes when they agree', () => {
    expect(closeGates(ready).find((g) => g.key === 'channels')).toMatchObject({ ok: true });
    expect(closeGates({ ...ready, report: { ...report, channels: null } }).some((g) => g.key === 'channels')).toBe(
      false,
    );
  });
  it("fails when the channels don't add up, or a platform's channel isn't what it owes, or the orders aren't the bills", () => {
    const off = { ...report, channels: { ...report.channels!, dine_in: { sales: inr(59_000), orders: 50 } } };
    expect(channelProblems(off)[0]).toMatch(/channels add up to ₹99,000/);
    expect(channelProblems({ ...report, swiggy: inr(20_000) })).toEqual([
      expect.stringMatching(/Swiggy's channel sales/),
    ]);
    expect(channelProblems({ ...report, bills: 81 })).toEqual([
      expect.stringMatching(/orders add up to 80, the bills to 81/),
    ]);
    expect(closeGates({ ...ready, report: off }).find((g) => g.key === 'channels')!.ok).toBe(false);
  });
  it('lists the days with no report', () => {
    expect(missingDays('2026-12-01', '2026-12-05', ['2026-12-01', '2026-12-03', '2026-12-05'])).toEqual([
      '2026-12-02',
      '2026-12-04',
    ]);
  });
});

describe('posting money in', () => {
  it('the sales entry puts what each platform owes in its receivable', () => {
    const e = salesDay({
      ...B,
      gross: inr(1_05_000),
      discounts: inr(5_000),
      taxesAndService: kobo(476_190),
      cgst: kobo(238_095),
      sgst: kobo(238_095),
      vat: kobo(0),
      card: inr(30_000),
      cash: inr(20_000),
      transfer: inr(14_000),
      upi: inr(14_000),
      guestCredit: kobo(0),
      swiggy: inr(21_000),
      zomato: inr(15_000),
    });
    expect(e.lines.filter((l) => ['1110', '1120', '1130'].includes(l.account))).toEqual([
      { account: '1110', debit: inr(21_000), credit: 0 },
      { account: '1120', debit: inr(15_000), credit: 0 },
    ]);
  });
  it('a settlement batch: bank, fee and the GST on the fee make up the sales it clears', () => {
    const e = settlementBatch({
      ...B,
      channel: 'card',
      gross: inr(50_000),
      fee: inr(900),
      feeGst: inr(162),
      reference: 'UTR1',
    });
    expect(e.lines).toEqual([
      { account: '1020', debit: inr(48_938), credit: 0 },
      { account: '6700', debit: inr(900), credit: 0 },
      { account: '1300', debit: inr(162), credit: 0 },
      { account: '1010', debit: 0, credit: inr(50_000) },
    ]);
    expect(
      settlementBatch({
        ...B,
        channel: 'upi',
        gross: inr(100),
        fee: kobo(0),
        feeGst: kobo(0),
        reference: 'Q',
      }).lines.at(-1)!.account,
    ).toBe('1015');
    expect(() =>
      settlementBatch({ ...B, channel: 'card', gross: inr(100), fee: inr(90), feeGst: inr(20), reference: 'X' }),
    ).toThrow(/more than the settlement/);
  });
  it('a platform payout clears the receivable, each deduction to its account, the 9(5) GST back out of CGST and SGST', () => {
    const e = platformPayout({
      ...B,
      platform: 'swiggy',
      utr: 'SWG1',
      orders: inr(21_000),
      commission: inr(4_620),
      commissionGst: kobo(83_160),
      tds: inr(210),
      tcs: inr(100),
      gstPaid: kobo(100_001),
      adjustments: inr(250),
      net: kobo(2_100_000 - 462_000 - 83_160 - 21_000 - 10_000 - 100_001 - 25_000),
    });
    assertBalanced(e);
    const by = Object.fromEntries(e.lines.map((l) => [l.account, l.debit || -l.credit]));
    expect(by).toMatchObject({
      '6750': inr(4_620),
      '1300': 83_160,
      '1310': inr(210),
      '1320': inr(100),
      '2310': 50_001,
      '2320': 50_000,
      '6760': inr(250),
      '1110': -inr(21_000),
    });
    const plus = platformPayout({
      ...B,
      platform: 'district',
      utr: 'D1',
      orders: inr(1_000),
      commission: inr(100),
      commissionGst: kobo(0),
      tds: kobo(0),
      tcs: kobo(0),
      gstPaid: kobo(0),
      adjustments: -inr(50),
      net: inr(950),
    });
    expect(plus.lines).toContainEqual({ account: '6760', debit: 0, credit: inr(50) });
    expect(() =>
      platformPayout({
        ...B,
        platform: 'zomato',
        utr: 'Z',
        orders: inr(100),
        commission: inr(10),
        commissionGst: kobo(0),
        tds: kobo(0),
        tcs: kobo(0),
        gstPaid: kobo(0),
        adjustments: 0,
        net: inr(80),
      }),
    ).toThrow(/isn't the payout/);
  });
});

describe('reading settlement files', () => {
  const FILE = csvTable(
    [
      'Merchant settlement report',
      'Transaction Date,Settlement Date,UTR No,Payment Mode,Transaction Amount,MDR,GST on MDR,Net Amount',
      '05/12/2026,07/12/2026,UTR900,Card,"10,000.00",180.00,32.40,9787.60',
      '06/12/2026,07/12/2026,UTR900,Card,"5,000.00",90.00,16.20,4893.80',
      '06/12/2026,07/12/2026,UTR901,UPI,"2,000.00",0,0,2000.00',
      'Total,,,,"17,000.00",,,',
    ].join('\n'),
  );
  it('groups the rows into settlements by reference and channel, with their days, fees and fee GST', () => {
    const r = readSettlementFile(FILE);
    expect(r.error).toBeUndefined();
    expect(r.batches).toEqual([
      {
        reference: 'UTR900',
        channel: 'card',
        paidOn: '2026-12-07',
        gross: inr(15_000),
        fee: inr(270),
        feeGst: kobo(4_860),
        net: kobo(1_468_140),
        days: [
          { date: '2026-12-05', amount: inr(10_000) },
          { date: '2026-12-06', amount: inr(5_000) },
        ],
        rows: 2,
        problems: [],
      },
      {
        reference: 'UTR901',
        channel: 'upi',
        paidOn: '2026-12-07',
        gross: inr(2_000),
        fee: kobo(0),
        feeGst: kobo(0),
        net: inr(2_000),
        days: [{ date: '2026-12-06', amount: inr(2_000) }],
        rows: 1,
        problems: [],
      },
    ]);
  });
  it("a settlement that doesn't add up says so; a file without its columns is refused", () => {
    const bad = readSettlementFile(csvTable('UTR,Amount,Fee,Net\nU1,100.00,2.00,99.00'));
    expect(bad.batches[0]!.problems).toEqual([expect.stringMatching(/isn't what the file says was paid/)]);
    expect(readSettlementFile(csvTable('Date,Narration\n1/12/2026,hello')).error).toMatch(/reference/);
  });
  it('a settlement with no transaction dates clears the oldest days first', () => {
    expect(
      allocateOldest(
        [
          { date: '2026-12-02', open: 500 },
          { date: '2026-12-01', open: 300 },
        ],
        600,
      ),
    ).toEqual([
      { date: '2026-12-01', amount: 300 },
      { date: '2026-12-02', amount: 300 },
    ]);
    expect(allocateOldest([{ date: '2026-12-01', open: 300 }], 600)).toBeNull();
  });
  it('reads spreadsheet cells: rupee numbers, dates, Excel day numbers, brackets for minus', () => {
    expect(cellMoney(1234.5)).toBe(123_450);
    expect(cellMoney('(1,200.00)')).toBe(-120_000);
    expect(cellMoney('₹ 2,50,000')).toBe(25_000_000);
    expect(cellDate(new Date(Date.UTC(2026, 11, 7)))).toBe('2026-12-07');
    expect(cellDate(46363)).toBe('2026-12-07');
    expect(cellDate('7-Dec-2026')).toBe('2026-12-07');
  });
});

describe('reading a platform payout and checking it', () => {
  const FILE = csvTable(
    [
      'Order ID,Order Date,Customer Payable,Commission,GST on Commission,TDS,TCS,GST deducted u/s 9(5),Other deductions,Net Payable,UTR,Payout Date',
      'S-1,05/12/2026,1000.00,220.00,39.60,10.00,5.00,47.62,0,677.78,SWGUTR1,09/12/2026',
      'S-2,05/12/2026,500.00,-150.00,-27.00,-5.00,-2.50,-23.81,-20.00,271.69,SWGUTR1,09/12/2026',
      'S-3,06/12/2026,800.00,176.00,31.68,8.00,4.00,38.10,0,542.22,SWGUTR1,09/12/2026',
    ].join('\n'),
  );
  const r = readPayoutFile(FILE);
  const p = r.payouts[0]!;
  it('reads one payout per UTR, deductions as deductions whatever their sign, the rest as other deductions', () => {
    expect(r.payouts).toHaveLength(1);
    expect(p).toMatchObject({
      utr: 'SWGUTR1',
      paidOn: '2026-12-09',
      periodFrom: '2026-12-05',
      periodTo: '2026-12-06',
      orders: inr(2_300),
      commission: inr(546),
      commissionGst: kobo(9_828),
      tds: inr(23),
      tcs: kobo(1_150),
      gstPaid: kobo(10_953),
      net: kobo(149_169),
      problems: [],
    });
    expect(p.adjustments).toBe(2_000);
    expect(p.orders - p.commission - p.commissionGst - p.tds - p.tcs - p.gstPaid - p.adjustments).toBe(p.net);
    expect(p.lines.map((l) => l.ref)).toEqual(['S-1', 'S-2', 'S-3']);
  });
  it('checks it against the reports: a day paid beyond what was sold, orders paid before, commission off the agreed rate', () => {
    const c = payoutChecks({
      platform: 'swiggy',
      payout: p,
      soldByDay: { '2026-12-05': inr(1_500), '2026-12-06': inr(700) },
      paidByDay: {},
      commissionBp: 2200,
      paidRefs: new Set(['S-3']),
    });
    expect(c.days).toEqual([
      { date: '2026-12-05', sold: inr(1_500), paidBefore: 0, inPayout: inr(1_500), left: 0 },
      { date: '2026-12-06', sold: inr(700), paidBefore: 0, inPayout: inr(800), left: -inr(100) },
    ]);
    expect(c.findings.map((f) => f.kind)).toEqual([
      'more_than_sold',
      'already_paid',
      'commission_drift',
      'commission_drift',
    ]);
    expect(c.findings[3]!.text).toMatch(/Order S-2: commission 30% against 22%/);
    expect(
      payoutChecks({
        platform: 'swiggy',
        payout: p,
        soldByDay: {},
        paidByDay: {},
        commissionBp: null,
        paidRefs: new Set(),
      }).findings.map((f) => f.kind),
    ).toEqual(['no_sales', 'no_sales', 'no_terms']);
  });
  it('a file without order ids is refused', () => {
    expect(readPayoutFile(csvTable('Date,Amount\n1/12/2026,100')).error).toMatch(/order id/);
  });
});

describe('what is still to arrive, by age', () => {
  it("puts each day's open money in its bucket", () => {
    expect(
      ageing(
        [
          { date: '2026-12-06', open: 100 },
          { date: '2026-11-25', open: 200 },
          { date: '2026-10-01', open: 50 },
          { date: '2026-12-01', open: 0 },
        ],
        '2026-12-08',
      ),
    ).toEqual([
      { bucket: 'Up to 7 days', amount: 100, days: 1 },
      { bucket: '8 to 15 days', amount: 200, days: 1 },
      { bucket: '16 to 30 days', amount: 0, days: 0 },
      { bucket: 'Over 30 days', amount: 50, days: 1 },
    ]);
  });
});
