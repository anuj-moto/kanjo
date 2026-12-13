import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY,
  POS_PARSER_VERSION,
  banking,
  cashVerdict,
  billsTotal,
  closeGates,
  inr,
  isSplit,
  kobo,
  parsePosText,
  paymentSplit,
  readGross,
  reportNetSales,
  salesDay,
  splitGst,
  type CloseState,
} from '../src';

// The walkthrough's sales day (26 Oct) as an Indian POS day-end report might print it: GST in two halves, card
// networks and UPI apps on lines of their own, amounts in Indian grouping.
const REPORT = `SAFFRON & SALT - BANDRA
Day end report 26/10/2026
Gross sales              1,65,000.00
Discounts                   3,300.00
CGST @ 2.5%                 3,850.00
SGST @ 2.5%                 3,850.00
Net sales                1,61,700.00
Covers                           142
Bills                             58
Average per cover           1,138.73
PAYMENTS
Card (Visa / Mastercard)   40,200.00
RuPay                      12,000.00
UPI (Google Pay / PhonePe) 50,000.00
Paytm                      28,000.00
Cash                       26,500.00
Guest credit                5,000.00
Total payments           1,61,700.00
VOIDS
Void: Butter chicken          450.00
Void - Masala chaas           120.00`;

describe('reading the POS day-end report', () => {
  it('places every figure by its label, and keeps what it can’t place for the GM', () => {
    const p = parsePosText(REPORT);
    expect(p.fields).toEqual({
      gross: inr(1_65_000),
      discounts: inr(3_300),
      taxesAndService: inr(7_700),
      covers: 142,
      bills: 58,
      card: inr(52_200),
      cash: inr(26_500),
      transfer: inr(78_000),
      guestCredit: inr(5_000),
      cgst: inr(3_850),
      sgst: inr(3_850),
      vat: inr(0),
      service: null,
      upi: inr(78_000),
    });
    expect(p.voids).toEqual([
      { item: 'Butter chicken', amount: inr(450) },
      { item: 'Masala chaas', amount: inr(120) },
    ]);
    expect(p.unplaced).toEqual(
      expect.arrayContaining(['Net sales 1,61,700.00', 'Average per cover 1,138.73', 'Total payments 1,61,700.00']),
    );
    expect(p.reportDate).toBe('2026-10-26');
    expect(p.channels).toBeNull();
    expect(POS_PARSER_VERSION).toBe('pos-generic@5');
  });
  it('adds up the two GST halves, the card networks and the UPI apps, and lists each line it used', () => {
    const p = parsePosText(REPORT);
    expect(p.matched).toEqual(
      expect.arrayContaining([
        'CGST @ 2.5% 3,850.00',
        'SGST @ 2.5% 3,850.00',
        'Card (Visa / Mastercard) 40,200.00',
        'RuPay 12,000.00',
        'UPI (Google Pay / PhonePe) 50,000.00',
        'Paytm 28,000.00',
      ]),
    );
  });
  it('six UPI and bank lines add up to one transfer figure, the UPI apps kept apart inside it', () => {
    const p = parsePosText(
      [
        'UPI 12,000.00',
        'Google Pay 8,500.00',
        'PhonePe 9,000.00',
        'Paytm 4,000.00',
        'NEFT 10,000.00',
        'IMPS 5,000.00',
      ].join('\n'),
    );
    expect(p.fields.transfer).toBe(inr(48_500));
    expect(p.fields.upi).toBe(inr(33_500));
    expect(p.matched).toHaveLength(6);
    expect(p.unplaced).toEqual([]);
  });
  it('card networks on their own lines add up to one card figure', () => {
    const p = parsePosText('Visa 20,000.00\nMastercard 7,500.00\nRuPay 5,000.00');
    expect(p.fields.card).toBe(inr(32_500));
    expect(p.matched).toEqual(['Visa 20,000.00', 'Mastercard 7,500.00', 'RuPay 5,000.00']);
  });
  it('a second cash line is left for the GM rather than added (it may be a refund)', () => {
    const p = parsePosText('Cash 10,000.00\nCash 500.00');
    expect(p.fields.cash).toBe(inr(10_000));
    expect(p.unplaced).toEqual(['Cash 500.00']);
  });
  it('a bar’s VAT line (state VAT on alcohol, outside GST) adds to the taxes with the GST lines', () => {
    const p = parsePosText('Gross sales 1,000.00\nCGST @ 2.5% 20.00\nSGST @ 2.5% 20.00\nVAT @ 20% 120.00');
    expect(p.fields.taxesAndService).toBe(inr(160));
    expect(p.fields).toMatchObject({ cgst: inr(20), sgst: inr(20), vat: inr(120) });
    expect(p.unplaced).toEqual([]);
  });
  it('one combined GST line is split evenly into CGST and SGST, the odd paisa to CGST', () => {
    const p = parsePosText('Gross sales 1,000.00\nGST @ 5% 47.51');
    expect(p.fields).toMatchObject({ cgst: kobo(2_376), sgst: kobo(2_375), vat: inr(0), taxesAndService: kobo(4_751) });
    expect(splitGst(4_751)).toEqual({ cgst: 2_376, sgst: 2_375 });
    expect(splitGst(0)).toEqual({ cgst: 0, sgst: 0 });
  });
  it('a GST line beside CGST and SGST lines is their total, so it is left for the GM, not counted twice', () => {
    const p = parsePosText('CGST 20.00\nSGST 20.00\nGST 40.00');
    expect(p.fields.taxesAndService).toBe(inr(40));
    expect(p.unplaced).toEqual(['GST 40.00']);
  });
  it('a bare “Tax” line and an IGST line are never guessed: the GM types them', () => {
    const p = parsePosText('Gross sales 1,000.00\nTax 60.00\nIGST 18% 18.00');
    expect(p.fields).toMatchObject({ taxesAndService: null, cgst: null, sgst: null, vat: null });
    expect(p.unplaced).toEqual(['Tax 60.00', 'IGST 18% 18.00']);
  });
  it('the service charge is its own figure, not a tax', () => {
    const p = parsePosText('Service charge 5% 95.00\nCGST 2.5% 25.00\nSGST 2.5% 25.00');
    expect(p.fields).toMatchObject({ service: inr(95), taxesAndService: inr(50) });
  });
  it('a report saved before the split (no CGST, SGST, VAT or UPI) is not split; the parser’s own reports are', () => {
    const f = parsePosText(REPORT).fields;
    expect(isSplit(f)).toBe(true);
    expect(isSplit({ ...f, cgst: null, sgst: null, vat: null, upi: null })).toBe(false);
    expect(isSplit({ ...f, upi: null })).toBe(false);
    expect(
      isSplit({ ...f, taxesAndService: kobo(0), transfer: kobo(0), cgst: null, sgst: null, vat: null, upi: null }),
    ).toBe(true);
  });
  it('reads figures printed with ₹, Rs. or INR in front', () => {
    const p = parsePosText('Gross sales ₹1,65,000.00\nDiscounts Rs. 3,300.00\nCash INR 26,500\nGuest credit Rs 5,000');
    expect(p.fields).toMatchObject({
      gross: inr(1_65_000),
      discounts: inr(3_300),
      cash: inr(26_500),
      guestCredit: inr(5_000),
    });
  });
  it('the payments add up to the bills; net sales are before tax', () => {
    const f = parsePosText(REPORT).fields;
    expect(paymentSplit(f)).toBe(billsTotal(f));
    expect(billsTotal(f)).toBe(inr(1_61_700));
    expect(reportNetSales(f)).toBe(inr(1_54_000));
  });
  it('a figure it can’t read stays empty rather than guessed', () => {
    expect(parsePosText('Gross sales 1.65.000\nCovers 14O').fields).toMatchObject({ gross: null, covers: null });
  });
});

// The same day as a report that prints gross before tax: guests paid the subtotal less discounts plus the GST.
const BEFORE_TAX = `Gross sales              1,57,300.00
Discounts                   3,300.00
CGST @ 2.5%                 3,850.00
SGST @ 2.5%                 3,850.00
Grand total              1,61,700.00
Card                       52,200.00
UPI                        78,000.00
Cash                       26,500.00
Guest credit                5,000.00`;

describe('reading gross either way', () => {
  const day = parsePosText(REPORT).fields,
    before = parsePosText(BEFORE_TAX).fields;
  it('a gross that includes the GST is read as it is', () => {
    expect(readGross(day)).toEqual({ reading: 'with_tax', gross: inr(1_65_000), roundOff: 0 });
  });
  it('a gross printed before tax is put in the including-tax form, so the same day posts the same books', () => {
    expect(before.gross).toBe(inr(1_57_300));
    expect(readGross(before)).toEqual({ reading: 'before_tax', gross: inr(1_65_000), roundOff: 0 });
    const B = { outletId: 'o', businessDate: '2026-10-26', idempotencyKey: 's' };
    const posted = (g: typeof day) =>
      salesDay({
        ...B,
        gross: readGross(g)!.gross,
        discounts: g.discounts!,
        taxesAndService: g.taxesAndService!,
        card: g.card!,
        cash: g.cash!,
        transfer: g.transfer!,
        guestCredit: g.guestCredit!,
      }).lines;
    expect(posted(before)).toEqual(posted(day));
  });
  it('a round-off up to ₹1 goes into sales, in either reading', () => {
    const paidMore = (f: typeof day, paise: number) => ({ ...f, cash: kobo(f.cash! + paise) });
    expect(readGross(paidMore(day, 40))).toEqual({
      reading: 'with_tax',
      gross: kobo(inr(1_65_000) + 40),
      roundOff: 40,
    });
    expect(readGross(paidMore(day, -100))).toEqual({
      reading: 'with_tax',
      gross: kobo(inr(1_65_000) - 100),
      roundOff: -100,
    });
    expect(readGross(paidMore(before, -60))).toEqual({
      reading: 'before_tax',
      gross: kobo(inr(1_65_000) - 60),
      roundOff: -60,
    });
    const g = paidMore(before, 100);
    const e = salesDay({
      outletId: 'o',
      businessDate: '2026-10-26',
      idempotencyKey: 's',
      gross: readGross(g)!.gross,
      discounts: g.discounts!,
      taxesAndService: g.taxesAndService!,
      card: g.card!,
      cash: g.cash!,
      transfer: g.transfer!,
      guestCredit: g.guestCredit!,
    });
    expect(e.lines.find((l) => l.account === '4000')?.credit).toBe(kobo(inr(1_57_300) + 100));
  });
  it('payments more than ₹1 away from both readings do not add up, and the gate says so in rupees', () => {
    expect(readGross({ ...day, cash: kobo(day.cash! + 101) })).toBeNull();
    expect(readGross({ ...before, cash: kobo(before.cash! - 101) })).toBeNull();
    const gate = closeGates({
      report: { ...day, cash: inr(30_000) },
      voidsUnexplained: 0,
      slipTotal: inr(52_200),
      counted: true,
      cashDifference: 0,
      cashNote: false,
      cashApproved: false,
      openExceptions: 0,
      deliveriesOpen: 0,
    }).find((g) => g.key === 'split')!;
    expect(gate).toMatchObject({ ok: false, detail: 'Payments ₹1,65,200, bills ₹1,61,700' });
  });
  it('the round-off allowed is the limit in force', () => {
    expect(readGross({ ...day, cash: kobo(day.cash! + 60) }, { ...DEFAULT_POLICY, lineRounding: kobo(50) })).toBeNull();
  });
});

describe('closing the day', () => {
  const ready: CloseState = {
    report: parsePosText(REPORT).fields,
    voidsUnexplained: 0,
    slipTotal: inr(52_200),
    counted: true,
    cashDifference: 0,
    cashNote: false,
    cashApproved: false,
    openExceptions: 0,
    deliveriesOpen: 0,
  };
  const failing = (s: CloseState) =>
    closeGates(s)
      .filter((g) => !g.ok)
      .map((g) => g.key);
  const gate = (s: CloseState, key: string) => closeGates(s).find((g) => g.key === key)!;
  it('closes only when every gate passes', () => {
    expect(failing(ready)).toEqual([]);
    expect(failing({ ...ready, report: parsePosText(BEFORE_TAX).fields })).toEqual([]);
    expect(failing({ ...ready, slipTotal: inr(52_000) })).toEqual(['slip']);
    expect(failing({ ...ready, voidsUnexplained: 1, openExceptions: 2, deliveriesOpen: 1 })).toEqual([
      'voids',
      'exceptions',
      'deliveries',
    ]);
    expect(failing({ ...ready, report: null, counted: false, cashDifference: null })).toEqual([
      'report',
      'split',
      'slip',
      'cash',
    ]);
  });
  it('says what each gate still needs, in the card slip’s words', () => {
    expect(gate(ready, 'slip').label).toBe('Card slip matches the POS card total');
    expect(gate({ ...ready, slipTotal: null }, 'slip').detail).toBe('Type the card slip total');
    expect(gate({ ...ready, counted: false, cashDifference: null }, 'cash').detail).toBe('Count the cash');
    expect(gate({ ...ready, cashDifference: inr(1_200) }, 'cash').detail).toBe('Explain the difference');
    expect(gate({ ...ready, cashDifference: -inr(2_500), cashNote: true }, 'cash').detail).toBe(
      'The owner approves a difference this size',
    );
  });
  it('a cash difference is fine within ₹500, explained up to ₹2,000, and the owner’s above that', () => {
    expect(cashVerdict(-inr(500))).toBe('ok');
    expect(cashVerdict(inr(1_200))).toBe('explain');
    expect(cashVerdict(inr(2_000))).toBe('explain');
    expect(cashVerdict(-inr(2_500))).toBe('owner');
    expect(failing({ ...ready, cashDifference: inr(1_200) })).toEqual(['cash']);
    expect(failing({ ...ready, cashDifference: inr(1_200), cashNote: true })).toEqual([]);
    expect(failing({ ...ready, cashDifference: -inr(2_500), cashNote: true })).toEqual(['cash']);
    expect(failing({ ...ready, cashDifference: -inr(2_500), cashNote: true, cashApproved: true })).toEqual([]);
  });
  it('cash banked moves from the till to the bank', () => {
    const e = banking({
      outletId: 'o',
      businessDate: '2026-10-28',
      idempotencyKey: 'bank:1',
      amount: inr(50_000),
      reference: 'HDFC DEP 4411',
    });
    expect(e.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ['1020', inr(50_000), 0],
      ['1000', 0, inr(50_000)],
    ]);
    expect(e.memo).toBe('Cash banked, HDFC DEP 4411');
  });
});

describe('a floor outlet’s report, built from its bills', () => {
  // The Saturday in supabase test 32: 5 bills, 10 covers; dishes ₹2,640, service charge ₹240, GST ₹132, ₹240 off; ₹80
  // of tips on top of the bills (₹60 on cards, ₹20 in cash), inside the card and cash totals.
  const bills: NonNullable<CloseState['report']> = {
    gross: kobo(301_200),
    discounts: kobo(24_000),
    taxesAndService: kobo(13_200),
    service: kobo(24_000),
    tips: kobo(8_000),
    covers: 10,
    bills: 5,
    card: kobo(156_150),
    cash: kobo(89_750),
    transfer: kobo(39_300),
    guestCredit: kobo(0),
    cgst: kobo(6_600),
    sgst: kobo(6_600),
    vat: kobo(0),
    upi: kobo(39_300),
  };
  const ready: CloseState = {
    report: bills,
    voidsUnexplained: 0,
    slipTotal: kobo(156_150),
    counted: true,
    cashDifference: 0,
    cashNote: false,
    cashApproved: false,
    openExceptions: 0,
    deliveriesOpen: 0,
    tables: { open: 0, stale: false },
  };
  const failing = (s: CloseState) =>
    closeGates(s)
      .filter((g) => !g.ok)
      .map((g) => g.key);
  const gate = (s: CloseState, key: string) => closeGates(s).find((g) => g.key === key)!;

  it('is read with tax and no round-off: the payments are the bills plus the tips', () => {
    expect(paymentSplit(bills)).toBe(kobo(285_200));
    expect(readGross(bills)).toEqual({ reading: 'with_tax', gross: kobo(301_200), roundOff: 0 });
  });
  it('left without its tips, the payments run ₹80 over and don’t add up', () => {
    expect(readGross({ ...bills, tips: null })).toBeNull();
    expect(readGross({ ...bills, tips: kobo(0) })).toBeNull();
  });
  it('posts the service charge, CGST, SGST and the tips on their own lines, and UPI to UPI clearing', () => {
    const e = salesDay({
      outletId: 'o',
      businessDate: '2026-12-20',
      idempotencyKey: 's',
      gross: readGross(bills)!.gross,
      discounts: bills.discounts!,
      taxesAndService: bills.taxesAndService!,
      service: bills.service!,
      tips: bills.tips!,
      card: bills.card!,
      cash: bills.cash!,
      transfer: bills.transfer!,
      guestCredit: bills.guestCredit!,
      cgst: bills.cgst!,
      sgst: bills.sgst!,
      vat: bills.vat!,
      upi: bills.upi!,
    });
    expect(e.lines.filter((l) => l.credit > 0).map((l) => [l.account, l.credit])).toEqual([
      ['4000', 264_000],
      ['2310', 6_600],
      ['2320', 6_600],
      ['4100', 24_000],
      ['2400', 8_000],
    ]);
    expect(e.lines.filter((l) => l.debit > 0).map((l) => [l.account, l.debit])).toEqual([
      ['1010', 156_150],
      ['1000', 89_750],
      ['1015', 39_300],
      ['4900', 24_000],
    ]);
  });
  it('closes only when every table is paid, the report has every bill, and the slip matches the card with its tips', () => {
    expect(closeGates(ready).map((g) => g.key)).toEqual([
      'report',
      'tables',
      'fresh',
      'split',
      'slip',
      'voids',
      'cash',
      'exceptions',
      'deliveries',
    ]);
    expect(failing(ready)).toEqual([]);
    expect(failing({ ...ready, tables: { open: 1, stale: false } })).toEqual(['tables']);
    expect(failing({ ...ready, tables: { open: 0, stale: true } })).toEqual(['fresh']);
    expect(failing({ ...ready, slipTotal: kobo(156_150 - 6_000) })).toEqual(['slip']); // the card without its tips
    expect(
      failing({ ...ready, report: null, counted: false, cashDifference: null, tables: { open: 2, stale: false } }),
    ).toEqual(['report', 'tables', 'fresh', 'split', 'slip', 'cash']);
  });
  it('speaks of the bills, and says what each new gate still needs', () => {
    expect(gate(ready, 'report').label).toBe('Sales report built from the bills');
    expect(gate(ready, 'split').label).toBe('Payments add up to the bills and tips');
    expect(gate(ready, 'slip').label).toBe('Card slip matches the card paid on the bills');
    expect(gate({ ...ready, tables: { open: 2, stale: false } }, 'tables')).toMatchObject({
      label: 'No table still open',
      detail: '2 still open',
    });
    expect(gate({ ...ready, tables: { open: 0, stale: true } }, 'fresh')).toMatchObject({
      label: 'Report up to date with the bills',
      detail: 'Build the report again',
    });
    expect(gate({ ...ready, slipTotal: kobo(150_150) }, 'slip').detail).toBe(
      'Slip ₹1,501.50, card on the bills ₹1,561.50',
    );
    expect(gate({ ...ready, report: { ...bills, cash: kobo(89_750 - 2_000) } }, 'split')).toMatchObject({
      ok: false,
      detail: 'Payments ₹2,832, bills ₹2,772, tips ₹80',
    });
  });
  it('a void still waiting for the GM stops the close, under the voids gate', () => {
    expect(failing({ ...ready, voidsWaiting: 1 })).toEqual(['voids']);
    expect(gate({ ...ready, voidsWaiting: 2 }, 'voids').detail).toBe('2 waiting for the GM');
  });
  it('a report saved before the tax split must be split before the close', () => {
    const old = { ...bills, cgst: null, sgst: null, vat: null, upi: null };
    expect(failing({ ...ready, report: old })).toEqual(['taxes']);
    expect(gate({ ...ready, report: old }, 'taxes')).toMatchObject({
      label: 'Taxes and UPI split',
      detail: 'Read the report again, or type CGST, SGST, VAT and UPI',
    });
  });
  it('a POS report’s gates: no table gates, the same words', () => {
    const pos: CloseState = {
      ...ready,
      report: parsePosText(REPORT).fields,
      slipTotal: inr(52_200),
      tables: undefined,
    };
    expect(closeGates(pos).map((g) => g.key)).toEqual([
      'report',
      'split',
      'slip',
      'voids',
      'cash',
      'exceptions',
      'deliveries',
    ]);
    expect(gate(pos, 'report').label).toBe('Sales report in');
    expect(gate(pos, 'split').label).toBe('Payments add up to the bills');
    expect(gate(pos, 'slip').label).toBe('Card slip matches the POS card total');
    expect(failing(pos)).toEqual([]);
  });
});
