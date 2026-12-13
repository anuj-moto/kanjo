import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  billsTotal,
  kobo,
  ledgerNetSales,
  perCover,
  reportNetSales,
  salesDay,
  serviceCharge,
  splitGst,
  taxesByHead,
  upiSettlement,
} from '../src';

// One meaning of net sales: food and drink after discounts, before GST, VAT and service charge. Whatever a day's report
// says, the books it posts must give the same net sales as the report itself, and every screen reads one or the other.

const day = fc
  .record({
    food: fc.integer({ min: 100, max: 50_00_000_00 }), // a day with no sales posts no entry at all
    discountShare: fc.integer({ min: 0, max: 100 }),
    serviceBp: fc.constantFrom(0, 500, 1000),
    gstBp: fc.constantFrom(0, 500, 1800),
    vat: fc.integer({ min: 0, max: 2_00_000_00 }),
    cardShare: fc.integer({ min: 0, max: 100 }),
    upiShare: fc.integer({ min: 0, max: 100 }),
    bankShare: fc.integer({ min: 0, max: 100 }),
  })
  .map((d) => {
    const discounts = Math.floor((d.food * d.discountShare) / 100 / 4);
    const service = Math.floor(((d.food - discounts) * d.serviceBp) / 10000);
    const gst = Math.floor(((d.food - discounts + service) * d.gstBp) / 10000);
    const { cgst, sgst } = splitGst(gst);
    const gross = d.food + service + gst + d.vat;
    const paid = gross - discounts;
    const card = Math.floor((paid * d.cardShare) / 100);
    const transfer = Math.floor(((paid - card) * d.upiShare) / 100);
    const upi = Math.floor((transfer * d.bankShare) / 100);
    return {
      gross,
      discounts,
      service,
      cgst,
      sgst,
      vat: d.vat,
      taxes: cgst + sgst + d.vat,
      card,
      transfer,
      upi,
      cash: paid - card - transfer,
    };
  });

function toEntry(r: {
  gross: number;
  discounts: number;
  service: number;
  cgst: number;
  sgst: number;
  vat: number;
  taxes: number;
  card: number;
  transfer: number;
  upi: number;
  cash: number;
}) {
  return salesDay({
    outletId: 'o',
    businessDate: '2026-12-08',
    idempotencyKey: 'sales:o:2026-12-08',
    gross: kobo(r.gross),
    discounts: kobo(r.discounts),
    taxesAndService: kobo(r.taxes),
    service: kobo(r.service),
    card: kobo(r.card),
    cash: kobo(r.cash),
    transfer: kobo(r.transfer),
    guestCredit: kobo(0),
    cgst: kobo(r.cgst),
    sgst: kobo(r.sgst),
    vat: kobo(r.vat),
    upi: kobo(r.upi),
  });
}

describe('one net sales', () => {
  it('the books a report posts give the report’s own net sales, service charge and taxes', () => {
    fc.assert(
      fc.property(day, (r) => {
        const e = toEntry(r);
        const fromReport = reportNetSales({
          gross: r.gross,
          discounts: r.discounts,
          taxesAndService: r.taxes,
          service: r.service,
        });
        expect(ledgerNetSales(e.lines)).toBe(fromReport);
        expect(fromReport).toBe(r.gross - r.taxes - r.service - r.discounts);
        expect(serviceCharge(e.lines)).toBe(r.service);
        expect(taxesByHead(e.lines)).toEqual({ cgst: r.cgst, sgst: r.sgst, vat: r.vat, unsplit: 0 });
        expect(billsTotal({ gross: r.gross, discounts: r.discounts })).toBe(r.card + r.cash + r.transfer);
      }),
      { numRuns: 1000 },
    );
  });
  it('a report saved before the split (taxes and service together, posted to 2300) gives the same net sales', () => {
    fc.assert(
      fc.property(day, (r) => {
        const old = salesDay({
          outletId: 'o',
          businessDate: '2026-11-08',
          idempotencyKey: 'sales:o:2026-11-08',
          gross: kobo(r.gross),
          discounts: kobo(r.discounts),
          taxesAndService: kobo(r.taxes + r.service),
          card: kobo(r.card),
          cash: kobo(r.cash),
          transfer: kobo(r.transfer),
          guestCredit: kobo(0),
        });
        expect(ledgerNetSales(old.lines)).toBe(ledgerNetSales(toEntry(r).lines));
        expect(
          reportNetSales({ gross: r.gross, discounts: r.discounts, taxesAndService: r.taxes + r.service, service: 0 }),
        ).toBe(ledgerNetSales(old.lines));
        expect(old.lines.some((l) => l.account === '2310' || l.account === '1015')).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
  it('reads journal lines and ledger rows alike', () => {
    expect(
      ledgerNetSales([
        { account_code: '4000', debit_kobo: 0, credit_kobo: 1_000 },
        { account_code: '4900', debit_kobo: 100, credit_kobo: 0 },
      ]),
    ).toBe(900);
  });
  it('spend per cover is net sales over covers, half-up to the paisa', () => {
    expect(perCover(1_000, 3)).toBe(333);
    expect(perCover(1_001, 2)).toBe(501);
    expect(perCover(1_000, 0)).toBeNull();
    expect(perCover(1_000, null)).toBeNull();
  });
});

describe('the GST split', () => {
  it('CGST and SGST add up to the GST and differ by no more than a paisa, CGST taking the odd one', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_00_00_000 }), (g) => {
        const { cgst, sgst } = splitGst(g);
        expect(cgst + sgst).toBe(g);
        expect(cgst - sgst).toBe(g % 2);
      }),
    );
    expect(() => splitGst(-1)).toThrow();
    expect(() => splitGst(1.5)).toThrow();
  });
  it('the split must add up to the taxes, or nothing posts', () => {
    expect(() =>
      salesDay({
        outletId: 'o',
        businessDate: '2026-12-08',
        idempotencyKey: 's',
        gross: kobo(1_050),
        discounts: kobo(0),
        taxesAndService: kobo(50),
        card: kobo(1_050),
        cash: kobo(0),
        transfer: kobo(0),
        guestCredit: kobo(0),
        cgst: kobo(25),
        sgst: kobo(24),
        vat: kobo(0),
      }),
    ).toThrow(/must add up/);
  });
  it('UPI can’t be more than the transfers', () => {
    expect(() =>
      salesDay({
        outletId: 'o',
        businessDate: '2026-12-08',
        idempotencyKey: 's',
        gross: kobo(1_000),
        discounts: kobo(0),
        taxesAndService: kobo(0),
        card: kobo(0),
        cash: kobo(500),
        transfer: kobo(500),
        guestCredit: kobo(0),
        upi: kobo(600),
      }),
    ).toThrow(/UPI/);
  });
});

describe('the UPI settlement', () => {
  const base = {
    outletId: 'o',
    businessDate: '2026-12-08',
    idempotencyKey: 'settle-upi:o:2026-12-08',
    reference: 'UTR 123',
  };
  it('empties UPI clearing into the bank, less any fees', () => {
    const e = upiSettlement({ ...base, upiSales: kobo(10_000), received: kobo(9_980), fees: kobo(20) });
    expect(e.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ['1020', 9_980, 0],
      ['6700', 20, 0],
      ['1015', 0, 10_000],
    ]);
    expect(e.type).toBe('settlement');
  });
  it('a QR that pays the bank directly: all of it arrived, no fee', () => {
    const e = upiSettlement({ ...base, upiSales: kobo(10_000), received: kobo(10_000), fees: kobo(0) });
    expect(e.lines.map((l) => l.account)).toEqual(['1020', '1015']);
  });
  it('received and fees must add up to the day’s UPI', () => {
    expect(() => upiSettlement({ ...base, upiSales: kobo(10_000), received: kobo(9_000), fees: kobo(20) })).toThrow();
    expect(() => upiSettlement({ ...base, upiSales: kobo(0), received: kobo(0), fees: kobo(0) })).toThrow();
  });
});
