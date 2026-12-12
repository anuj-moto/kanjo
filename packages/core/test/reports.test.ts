import { describe, expect, it } from 'vitest';
import {
  billInputGst,
  dayBookTable,
  digestText,
  figures,
  generalLedgerTable,
  gstSummary,
  inr,
  kobo,
  ledgerNetSales,
  monthPnl,
  platformPayout,
  purchase,
  purchaseRegisterTable,
  salesDay,
  salesRegisterTable,
  stockCount,
  tableCsv,
  tallyVoucherType,
  tallyXml,
  trialBalanceTable,
  type BookEntry,
  type Entry,
} from '../src';

const B = { outletId: 'o', businessDate: '2026-11-30', idempotencyKey: 'k' };
let nextId = 1;
/** A core entry as the database would return it. */
const booked = (e: Entry, date = e.businessDate): BookEntry => ({
  id: nextId++,
  business_date: date,
  entry_type: e.type,
  memo: e.memo,
  linked_business_date: null,
  journal_lines: e.lines.map((l) => ({
    account_code: l.account,
    supplier_id: l.supplierId ?? null,
    debit_kobo: l.debit,
    credit_kobo: l.credit,
  })),
});

// A day's sales: ₹1,05,000 on the bills, ₹5,000 discount, ₹4,761.90 GST and ₹5,000 service charge, paid by card, cash, UPI and Swiggy.
const sales = booked(
  salesDay({
    ...B,
    businessDate: '2026-11-10',
    gross: inr(105_000),
    discounts: inr(5_000),
    taxesAndService: kobo(476_190),
    service: inr(5_000),
    cgst: kobo(238_095),
    sgst: kobo(238_095),
    card: inr(30_000),
    cash: inr(20_000),
    transfer: inr(14_000),
    upi: inr(14_000),
    guestCredit: kobo(0),
    swiggy: inr(36_000),
  }),
);
const bill = booked(
  purchase({
    ...B,
    businessDate: '2026-11-11',
    supplierId: 's1',
    supplierName: 'Fresh Farms',
    ref: 'INV-9',
    amount: inr(42_000),
    mode: 'credit',
  }),
);
const gst = booked(
  billInputGst({ ...B, businessDate: '2026-11-11', supplierName: 'Fresh Farms', ref: 'INV-9', gst: inr(2_000) }),
);
const payout = booked(
  platformPayout({
    ...B,
    businessDate: '2026-11-20',
    platform: 'swiggy',
    utr: 'UTR1',
    orders: inr(36_000),
    commission: inr(7_200),
    commissionGst: kobo(129_600),
    tds: inr(360),
    tcs: inr(180),
    gstPaid: inr(1_714),
    adjustments: kobo(0),
    net: kobo(3_600_000 - 720_000 - 129_600 - 36_000 - 18_000 - 171_400),
  }),
);
const count = booked(stockCount({ ...B, month: '2026-11-01', book: kobo(0), counted: inr(12_000) })!);

describe('month-end entries', () => {
  it('moves inventory to what was counted, against stock change', () => {
    expect(stockCount({ ...B, month: '2026-11-01', book: inr(10_000), counted: inr(12_500) })!.lines).toEqual([
      { account: '1200', debit: inr(2_500), credit: 0 },
      { account: '5100', debit: 0, credit: inr(2_500) },
    ]);
    expect(stockCount({ ...B, month: '2026-11-01', book: inr(10_000), counted: inr(8_000) })!.lines).toEqual([
      { account: '5100', debit: inr(2_000), credit: 0 },
      { account: '1200', debit: 0, credit: inr(2_000) },
    ]);
    expect(stockCount({ ...B, month: '2026-11-01', book: inr(10_000), counted: inr(10_000) })).toBeNull();
    expect(stockCount({ ...B, month: '2026-11-01', book: inr(10_000), counted: inr(1) })!.memo).toBe(
      'Stock count, November 2026',
    );
    expect(stockCount({ ...B, month: '2026-11-01', book: inr(1), counted: inr(1) })).toBeNull();
  });
  it('moves a bill’s GST from purchases to input credit', () => {
    const e = billInputGst({ ...B, supplierName: 'Fresh Farms', ref: 'INV-9', gst: inr(2_000) });
    expect(e.type).toBe('input_gst');
    expect(e.lines).toEqual([
      { account: '1300', debit: inr(2_000), credit: 0 },
      { account: '5000', debit: 0, credit: inr(2_000) },
    ]);
    expect(() => billInputGst({ ...B, supplierName: 'X', ref: '', gst: kobo(0) })).toThrow(/more than zero/);
  });
});

describe('the month’s profit', () => {
  const lines = [sales, bill, gst, payout, count].flatMap((e) => e.journal_lines);
  it('takes cost of sales as purchases less the stock built up, and agrees with Insights', () => {
    const p = monthPnl(lines, { counted: true, value: inr(12_000) });
    expect(p.netSales).toBe(ledgerNetSales(lines));
    expect(p.netSales).toBe(inr(105_000) - 476_190 - inr(5_000) - inr(5_000));
    expect(p.service).toBe(inr(5_000));
    expect(p.purchases).toBe(inr(40_000)); // the bill less its GST, claimed
    expect(p.stockChange).toBe(-inr(12_000));
    expect(p.costOfSales).toBe(inr(28_000));
    expect(p.operating).toBe(inr(7_200)); // the platform's commission
    // One meaning of profit: Insights' figures over the same lines.
    const f = figures(
      lines.map((l) => ({ day: '2026-11-30', entry_type: 'x', ...l })),
      [],
    );
    expect(p.profit).toBe(f.profit);
    expect(p.rows.find((r) => r.key === 'stock')!.label).toBe('Less stock built up');
    expect(p.rows.at(-1)).toMatchObject({ key: 'profit', label: 'Profit', amount: p.profit });
    expect(p.stockNote).toMatch(/₹12,000/);
  });
  it('says plainly when the stock wasn’t counted', () => {
    expect(monthPnl([], null).stockNote).toMatch(/isn’t counted yet/);
    expect(monthPnl([], { counted: false, note: 'Closed for Diwali' }).stockNote).toMatch(/Closed for Diwali/);
    expect(monthPnl([], null).foodCostBp).toBeNull();
  });
});

describe('the GST summary', () => {
  const bills = [
    {
      document_id: 1,
      business_date: '2026-11-11',
      supplier: 'Fresh Farms',
      supplier_gstin: '27AAAAA0000A1Z5',
      invoice_no: 'INV-9',
      bill_kobo: inr(42_000),
      taxable_kobo: inr(40_000),
      cgst_kobo: inr(1_000),
      sgst_kobo: inr(1_000),
      igst_kobo: 0,
      claimed: true,
    },
  ];
  it('takes the tax charged on sales, less what the platform paid under 9(5), less input credit', () => {
    const g = gstSummary({ entries: [sales, bill, gst, payout], claims: true, bills, platformSales: inr(36_000) });
    expect(g.outward[0]).toMatchObject({ cgst: 238_095, sgst: 238_095, taxable: inr(105_000) - 476_190 - inr(5_000) });
    expect(g.outward[1]).toMatchObject({ key: 'platform', cgst: -85_700, sgst: -85_700 });
    expect(g.inputs[0]).toMatchObject({ key: 'bills', cgst: inr(1_000), sgst: inr(1_000), taxable: inr(40_000) });
    expect(g.inputs[1]).toMatchObject({ key: 'fees', cgst: 64_800, sgst: 64_800 });
    // More credit than tax this month: nothing to pay, the rest carried.
    expect(g.payable).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(g.carried).toEqual({
      cgst: inr(1_000) + 64_800 - (238_095 - 85_700),
      sgst: inr(1_000) + 64_800 - (238_095 - 85_700),
      igst: 0,
    });
    expect(g.credits).toEqual({ tcs: inr(180), tds: inr(360) });
    expect(g.notes.join(' ')).toMatch(/3\.1\.1/);
  });
  it('claims nothing for a 5% restaurant, and says where the fees’ GST sits', () => {
    const g = gstSummary({ entries: [sales, bill, payout], claims: false, bills: [], platformSales: 0 });
    expect(g.inputs).toEqual([]);
    expect(g.payable.cgst).toBe(238_095 - 85_700);
    expect(g.notes[0]).toMatch(/doesn’t claim input credit/);
    expect(g.notes[1]).toMatch(/₹1,296/);
  });
  it('uses IGST credit against CGST, then SGST', () => {
    const igstBill = [{ ...bills[0]!, cgst_kobo: 0, sgst_kobo: 0, igst_kobo: inr(3_000) }];
    const g3 = gstSummary({
      entries: [sales, booked(billInputGst({ ...B, supplierName: 'A', ref: 'B', gst: inr(3_000) }))],
      claims: true,
      bills: igstBill,
      platformSales: 0,
    });
    expect(g3.payable).toEqual({ cgst: 0, sgst: 238_095 - (inr(3_000) - 238_095), igst: 0 });
    expect(g3.carried).toEqual({ cgst: 0, sgst: 0, igst: 0 });
  });
});

describe('the registers', () => {
  const all = [sales, bill, gst, payout, count];
  it('writes a CSV that a spreadsheet reads: DD/MM/YYYY and plain rupees', () => {
    const t = dayBookTable(all, '2026-11-01', '2026-11-30');
    const csv = tableCsv(t);
    expect(csv.split('\n')[0]).toBe('Date,Entry,Type,Narration,Belongs to,Account,Supplier,Debit,Credit');
    expect(csv).toContain('10/11/2026');
    expect(csv).toContain(',30000.00,');
    expect(t.totals!.debit).toBe(t.totals!.credit);
  });
  it('balances the trial balance', () => {
    const tb = trialBalanceTable(
      [
        { account_code: '1000', debit_kobo: 500, credit_kobo: 100 },
        { account_code: '4000', debit_kobo: 0, credit_kobo: 400 },
        { account_code: '1020', debit_kobo: 7, credit_kobo: 7 },
      ],
      '2026-11-30',
    );
    expect(tb.rows).toHaveLength(2);
    expect(tb.totals).toMatchObject({ code: 'Total', debit: 400, credit: 400 });
  });
  it('runs each account’s balance from its opening to its closing', () => {
    const gl = generalLedgerTable({
      opening: new Map([['1010', inr(1_000)]]),
      entries: all,
      from: '2026-11-01',
      to: '2026-11-30',
    });
    const card = gl.rows.filter((r) => String(r.account).startsWith('1010'));
    expect(card.map((r) => r.balance)).toEqual([inr(1_000), inr(31_000), inr(31_000)]);
    expect(card[0]!.type).toBe('Opening balance');
  });
  it('lists each sales day as the books have it', () => {
    const t = salesRegisterTable(
      all,
      [{ business_date: '2026-11-10', bills: 80, covers: 120 }],
      '2026-11-01',
      '2026-11-30',
    );
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]).toMatchObject({
      bills: 80,
      covers: 120,
      net: ledgerNetSales(sales.journal_lines),
      cgst: 238_095,
      platforms: inr(36_000),
      upi: inr(14_000),
    });
    expect(t.rows[0]!.per_cover).toBe(Math.round(ledgerNetSales(sales.journal_lines) / 120));
  });
  it('lists every bill with its GST, or says it isn’t typed', () => {
    const t = purchaseRegisterTable(
      [
        {
          document_id: 2,
          business_date: '2026-11-12',
          supplier: 'Dairy',
          supplier_gstin: null,
          invoice_no: 'D1',
          bill_date: null,
          mode: 'cash',
          amount_kobo: inr(500),
          gst: null,
        },
        {
          document_id: 1,
          business_date: '2026-11-11',
          supplier: 'Fresh Farms',
          supplier_gstin: '27AAAAA0000A1Z5',
          invoice_no: 'INV-9',
          bill_date: '2026-11-10',
          mode: 'credit',
          amount_kobo: inr(42_000),
          gst: { taxable_kobo: inr(40_000), cgst_kobo: inr(1_000), sgst_kobo: inr(1_000), igst_kobo: 0, claimed: true },
        },
      ],
      '2026-11-01',
      '2026-11-30',
    );
    expect(t.rows.map((r) => r.claimed)).toEqual(['Claimed', 'Not typed']);
    expect(t.totals).toMatchObject({ amount: inr(42_500), cgst: inr(1_000) });
  });
});

describe('Tally', () => {
  it('picks the voucher type Tally expects', () => {
    expect(tallyVoucherType(sales)).toBe('Sales');
    expect(tallyVoucherType(bill)).toBe('Purchase');
    expect(tallyVoucherType(payout)).toBe('Receipt');
    expect(tallyVoucherType(gst)).toBe('Journal');
    expect(
      tallyVoucherType({
        entry_type: 'banking',
        journal_lines: [
          { account_code: '1020', debit_kobo: 5, credit_kobo: 0 },
          { account_code: '1000', debit_kobo: 0, credit_kobo: 5 },
        ],
      }),
    ).toBe('Contra');
    expect(
      tallyVoucherType({
        entry_type: 'payment',
        journal_lines: [
          { account_code: '2000', debit_kobo: 5, credit_kobo: 0 },
          { account_code: '1020', debit_kobo: 0, credit_kobo: 5 },
        ],
      }),
    ).toBe('Payment');
  });
  it('writes each entry as a voucher whose amounts net to nothing, with the mapped ledger names', () => {
    const x = tallyXml({
      company: 'Saffron & Salt Pvt Ltd',
      entries: [bill, sales],
      names: {
        ledger: (c) => (c === '5000' ? 'Purchase A/c' : undefined),
        supplier: (id) => (id === 's1' ? 'Fresh Farms <Pune>' : undefined),
      },
    });
    expect(x).toContain('<SVCURRENTCOMPANY>Saffron &amp; Salt Pvt Ltd</SVCURRENTCOMPANY>');
    expect(x.indexOf('VCHTYPE="Sales"')).toBeLessThan(x.indexOf('VCHTYPE="Purchase"')); // in date order
    expect(x).toContain(
      '<LEDGERNAME>Purchase A/c</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-42000.00</AMOUNT>',
    );
    expect(x).toContain(
      '<LEDGERNAME>Fresh Farms &lt;Pune&gt;</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>42000.00</AMOUNT>',
    );
    expect(x).toContain('<LEDGERNAME>Card clearing</LEDGERNAME>');
    expect(x).toContain('<DATE>20261110</DATE>');
    for (const v of x.split('</VOUCHER>').slice(0, -1)) {
      const amounts = [...v.matchAll(/<AMOUNT>(-?\d+)\.(\d\d)<\/AMOUNT>/g)].map(
        (m) => Number(m[1]) * 100 + (m[1]!.startsWith('-') ? -1 : 1) * Number(m[2]),
      );
      expect(amounts.reduce((t, a) => t + a, 0)).toBe(0);
    }
  });
});

describe('the morning summary', () => {
  it('leads with net sales and lists only what happened', () => {
    const t = digestText({
      outlet: 'Bandra',
      date: '2026-12-07',
      closed: true,
      cashDifference: -25_000,
      voids: { count: 2, waiting: 1 },
      purchases: inr(8_000),
      costs: 0,
      sales: {
        net: inr(90_000),
        service: inr(5_000),
        covers: 120,
        cash: inr(20_000),
        card: inr(30_000),
        upi: inr(14_000),
        transfer: 0,
        platforms: inr(36_000),
        credit: 0,
      },
      waiting: { approvals: 3, bills: 0, differences: 1 },
    });
    expect(t.title).toBe('Bandra, Monday, 7 Dec: ₹90,000 net sales');
    expect(t.lines).toEqual([
      'Net sales ₹90,000, service charge ₹5,000, 120 covers at ₹750 each.',
      'Paid by cash ₹20,000, card ₹30,000, UPI ₹14,000, platforms ₹36,000.',
      'The cash counter was ₹250 short.',
      '2 voids, 1 still waiting for a decision.',
      'Purchases ₹8,000.',
      'Waiting: 3 approvals, 1 unexplained difference.',
    ]);
  });
  it('says when there was no report', () => {
    const t = digestText({
      outlet: 'Bandra',
      date: '2026-12-07',
      closed: false,
      cashDifference: null,
      voids: { count: 0, waiting: 0 },
      purchases: 0,
      costs: inr(1_200),
      sales: null,
      waiting: { approvals: 0, bills: 0, differences: 0 },
    });
    expect(t.title).toMatch(/no sales report/);
    expect(t.lines).toEqual(['No sales report for Monday, 7 Dec yet.', 'Costs ₹1,200.']);
  });
});
