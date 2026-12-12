import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { inr, kobo, ledgerNetSales, salesDay, serviceCharge } from '@kanjo/core';
import { as } from '../support/next';
import { atClock, sqlText, world, type World } from '../support/world';
import { plusDays, told, today } from '../support/views';
import {
  saveBillGst,
  saveInputCredit,
  saveStockCount,
  saveTallyLedgers,
  signTheMonth,
} from '@/app/(app)/reconcile/actions';
import { GET as exportMonth } from '@/app/(app)/reconcile/month/export/route';
import { GET as exportInsights } from '@/app/(app)/insights/export/route';
import { GET as cron } from '@/app/api/cron/[job]/route';
import { entries } from '@/server/books';
import { rpcAll, select } from '@/server/db';
import { monthReports } from '@/server/month-reports';
import { dayDigest, runDailySummaries } from '@/server/summary';
import { sourceFor } from '@/server/ask/tools';
import type { Outlet } from '@/server/session';

// Reports to trust: last month's sales day and a supplier's bill in the books; the accountant types the bill's GST and
// counts the stock; the profit is adjusted for the stock on hand, the GST summary takes the bill's input credit, every
// file comes out (CSV, Excel, Tally) and agrees with the books, and the month is signed. Then the owner's morning
// summary, written once; and the links that open the entries behind a figure.

const lastMonth = () => {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
};
const monthEnd = (first: string) => {
  const d = new Date(`${first}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const wire = (lines: { account: string; debit: number; credit: number; supplierId?: string }[]) =>
  JSON.stringify(
    lines.map((l) => ({
      account: l.account,
      debit: l.debit,
      credit: l.credit,
      ...(l.supplierId ? { supplier: l.supplierId } : {}),
    })),
  );

/** A day's sales posted at that evening's clock, as the close leaves them. */
function salesOn(w: World, date: string) {
  const e = salesDay({
    outletId: w.outlet,
    businessDate: date,
    idempotencyKey: `sales:${w.outlet}:${date}`,
    gross: inr(105_000),
    discounts: inr(5_000),
    taxesAndService: kobo(476_190),
    service: inr(5_000),
    cgst: kobo(238_095),
    sgst: kobo(238_095),
    card: inr(30_000),
    cash: inr(34_000),
    transfer: inr(14_000),
    upi: inr(14_000),
    guestCredit: kobo(0),
    swiggy: inr(22_000),
  });
  atClock(
    `${date} 23:00+05:30`,
    `select public.post_entry(${sqlText(w.outlet)}, ${sqlText(date)}, 'sales', ${sqlText(e.memo)}, ${sqlText(e.idempotencyKey)},
    ${sqlText(wire(e.lines))}::jsonb, 'posting-1.1', ${sqlText(w.people.gm.id)});`,
  );
  return e;
}

/** A credit bill from the vegetable supplier, posted as receiving leaves it: the document and its entry. */
function billOn(w: World, date: string, invoice: string, amount: number) {
  atClock(
    `${date} 20:00+05:30`,
    `do $$ declare e bigint; begin
    e := public.post_entry(${sqlText(w.outlet)}, ${sqlText(date)}, 'purchase', ${sqlText(`Purchase bill, ${w.supplierNames.veg} ${invoice}`)}, ${sqlText(`bill:${w.outlet}:${invoice}`)},
      ${sqlText(
        wire([
          { account: '5000', debit: amount, credit: 0 },
          { account: '2000', debit: 0, credit: amount, supplierId: w.suppliers.veg },
        ]),
      )}::jsonb, 'posting-1.1', ${sqlText(w.people.gm.id)});
    perform set_config('kanjo.writer', 'fn', true);
    insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, bill_date, mode, amount_kobo, created_by, entry_id)
    values (${sqlText(w.outlet)}, 'bill', ${sqlText(`bill:${w.outlet}:${invoice}`)}, 'posted', ${sqlText(date)}, ${sqlText(w.suppliers.veg)}, ${sqlText(invoice)}, ${sqlText(date)}, 'credit', ${amount}, ${sqlText(w.people.gm.id)}, e);
  end $$;`,
  );
}

const file = (month: string, report: string, format = 'csv') =>
  exportMonth(
    new Request(
      `http://localhost:3000/reconcile/month/export?month=${month.slice(0, 7)}&report=${report}&format=${format}`,
    ),
  );

describe('Reports to trust', () => {
  it('last month: the bill’s GST to input credit, the stock counted, the profit adjusted for it, every file from the books, and the month signed', async () => {
    const w = world('Month reports');
    const month = lastMonth(),
      last = monthEnd(month),
      ym = month.slice(0, 7);
    const sales = salesOn(w, `${ym}-10`);
    billOn(w, `${ym}-12`, 'INV-9', inr(42_000));
    const net = ledgerNetSales(sales.lines);

    await as(w.people.accountant);
    const before = await monthReports(w.outlet, month);
    expect(before.pnl).toMatchObject({
      netSales: net,
      service: inr(5_000),
      purchases: inr(42_000),
      stockChange: 0,
      stock: null,
    });
    expect(before.pnl.stockNote).toMatch(/isn’t counted yet/);
    expect(before.gst.claims).toBe(false);
    expect(before.bills).toEqual([
      expect.objectContaining({
        supplier: w.supplierNames.veg,
        invoice_no: 'INV-9',
        amount_kobo: inr(42_000),
        gst: null,
      }),
    ]);

    // The outlet charges 18% and claims input credit: the bill's GST moves out of purchases.
    expect(await saveInputCredit(true)).toEqual({ ok: true });
    const [doc] = await select<{ id: number }>('service', `documents?select=id&doc_key=eq.bill:${w.outlet}:INV-9`);
    expect(
      await saveBillGst({
        documentId: doc!.id,
        gstin: '27aaaaa0000a1z5',
        taxable: '40,000',
        cgst: '1,000',
        sgst: '1,000',
        igst: '',
      }),
    ).toEqual({ ok: true, note: 'Moved to input credit' });
    expect(
      await saveBillGst({ documentId: doc!.id, gstin: '', taxable: '40,000', cgst: '1,000', sgst: '1,000', igst: '' }),
    ).toEqual({ ok: false, message: 'The GST on this bill is already recorded.' });

    // The month's last night: ₹12,000 of stock on hand.
    expect(await saveStockCount(month, true, 'twelve', '')).toEqual({
      ok: false,
      message: 'The value "twelve" is unclear. Type it in rupees.',
    });
    expect(await saveStockCount(month, true, '12,000', 'Stores and the walk-in')).toEqual({
      ok: true,
      note: 'Counted: the month’s food cost is adjusted',
    });
    expect(await told(w, 'owner', /Stock counted/)).toBe(true);
    const [count] = await entries({ personId: w.people.accountant.id }, w.outlet, { type: 'stock_count' });
    expect(count).toMatchObject({ business_date: last, entry_type: 'stock_count' });

    const r = await monthReports(w.outlet, month);
    expect(r.pnl).toMatchObject({
      purchases: inr(40_000),
      stockChange: -inr(12_000),
      costOfSales: inr(28_000),
      stock: { counted: true, value: inr(12_000) },
    });
    expect(r.pnl.profit).toBe(net + serviceCharge(sales.lines) - inr(28_000));
    expect(r.pnl.foodCostBp).toBe(Math.round((inr(28_000) * 10_000) / net));
    expect(r.gst.outward[0]).toMatchObject({ cgst: 238_095, sgst: 238_095 });
    expect(r.gst.inputs[0]).toMatchObject({ key: 'bills', cgst: inr(1_000), sgst: inr(1_000) });
    // The ₹22,000 the platforms collected holds 5% GST that the platform pays (section 9(5)), by the month's orders as
    // the GSTR-1 has them: ₹20,952.38 before tax, ₹1,047.62 of GST, out of what the outlet owes.
    const platformTaxable = Math.round((inr(22_000) * 100) / 105),
      platformTax = inr(22_000) - platformTaxable;
    expect(r.gst.outward[1]).toMatchObject({
      key: 'platform',
      taxable: -platformTaxable,
      cgst: -Math.ceil(platformTax / 2),
      sgst: -Math.floor(platformTax / 2),
    });
    expect(r.gst.payable).toEqual({
      cgst: 238_095 - Math.ceil(platformTax / 2) - inr(1_000),
      sgst: 238_095 - Math.floor(platformTax / 2) - inr(1_000),
      igst: 0,
    });
    expect(r.gst.platformSales).toBe(platformTaxable);

    // Entries open by account, and an account's lines run from its opening balance.
    expect(
      (await entries({ personId: w.people.accountant.id }, w.outlet, { accounts: ['1300'] })).map((e) => e.entry_type),
    ).toEqual(['input_gst']);
    expect(
      (
        await rpcAll<{ entry_type: string; debit_kobo: number }>('service', 'account_lines', {
          p_outlet: w.outlet,
          p_account: '1200',
          p_from: month,
          p_to: last,
        })
      ).map((l) => [l.entry_type, l.debit_kobo]),
    ).toEqual([['stock_count', inr(12_000)]]);

    // Every file, from the books.
    const daybook = await (await file(month, 'daybook')).text();
    expect(daybook.split('\n')[0]).toBe('Date,Entry,Type,Narration,Belongs to,Account,Supplier,Debit,Credit');
    expect(daybook).toContain('Stock count');
    expect(daybook).toContain(w.supplierNames.veg);
    const tb = (await (await file(month, 'tb')).text()).trim().split('\n');
    const [, , dr, crd] = tb.at(-1)!.split(',');
    expect(tb.at(-1)).toMatch(/^Total,/);
    expect(dr).toBe(crd);
    const purchases = await (await file(month, 'purchases')).text();
    expect(purchases).toContain('27AAAAA0000A1Z5');
    expect(purchases).toContain('Claimed');
    const salesReg = (await (await file(month, 'sales')).text()).trim().split('\n');
    expect(salesReg).toHaveLength(3); // the header, the day, the total
    // The GSTR-1 draft: B2C sales in table 7, the platform orders in table 14 before tax, the same as 3.1.1.
    const r1 = await (await file(month, 'gstr1')).text();
    expect(r1.split('\n')[0]).toMatch(/^"?Table"?,"?Line"?/);
    expect(r1).toMatch(/\n"?7"?,/);
    expect(r1).toContain((platformTaxable / 100).toFixed(2));
    // The balance sheet at the month's end balances.
    const bs = (await (await file(month, 'bs')).text()).trim().split('\n');
    const amountOf = (label: RegExp) =>
      Number(
        bs
          .find((l) => label.test(l))!
          .split(',')
          .at(-1)!
          .replace(/"/g, ''),
      );
    expect(amountOf(/Total assets/)).toBe(amountOf(/Total liabilities and equity/));
    const gst = await file(month, 'gst', 'xlsx');
    expect(gst.headers.get('content-type')).toMatch(/spreadsheetml/);
    expect(gst.headers.get('content-disposition')).toMatch(new RegExp(`gst-summary-${ym}-draft\\.xlsx`));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await gst.arrayBuffer());
    const cells = wb.worksheets[0]!.getSheetValues().flat().map(String);
    expect(cells).toContain('To pay in cash');
    expect(await saveTallyLedgers('Test Foods Pvt Ltd', { 5000: 'Purchase A/c' })).toEqual({
      ok: true,
      note: '1 ledger named',
    });
    const tally = await (await file(month, 'tally')).text();
    expect(tally).toContain('<SVCURRENTCOMPANY>Test Foods Pvt Ltd</SVCURRENTCOMPANY>');
    expect(tally).toContain('VCHTYPE="Sales"');
    expect(tally).toContain(
      `<LEDGERNAME>${w.supplierNames.veg}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>42000.00</AMOUNT>`,
    );
    expect(tally).toContain(
      '<LEDGERNAME>Purchase A/c</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-42000.00</AMOUNT>',
    );
    expect((await file(month, 'nothing')).status).toBe(400);
    await as(w.people.gm);
    expect((await file(month, 'daybook')).status).toBe(403);

    // Signed: the files are final.
    await as(w.people.accountant);
    expect(await signTheMonth(month)).toEqual({ ok: true });
    await as(w.people.owner);
    expect(await signTheMonth(month)).toEqual({ ok: true });
    expect((await file(month, 'pnl')).headers.get('content-disposition')).toMatch(
      new RegExp(`profit-and-loss-${ym}\\.csv`),
    );
    await as(w.people.accountant);
    expect(await saveStockCount(month, true, '9,000', '')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/signed off/),
    });
  });

  it('the owner’s morning summary: yesterday in a few lines, written once, sent to the owner', async () => {
    const w = world('Morning summary');
    const yesterday = plusDays(today(), -1);
    salesOn(w, yesterday);
    billOn(w, yesterday, 'INV-77', inr(8_000));
    const d = await dayDigest(w.outlet, w.name, yesterday);
    expect(d.sales).toMatchObject({
      card: inr(30_000),
      cash: inr(34_000),
      upi: inr(14_000),
      platforms: inr(22_000),
      service: inr(5_000),
    });
    expect(d.purchases).toBe(inr(8_000));
    expect(await runDailySummaries(yesterday, [w.outlet])).toEqual({ outlets: 1, written: 1, emailed: 0, failed: [] });
    expect(await told(w, 'owner', /net sales/)).toBe(true);
    expect(await told(w, 'gm', /net sales/)).toBe(false);
    expect(await runDailySummaries(yesterday, [w.outlet])).toEqual({ outlets: 1, written: 0, emailed: 0, failed: [] });
    expect(
      (
        await cron(new Request('http://localhost:3000/api/cron/summary'), {
          params: Promise.resolve({ job: 'summary' }),
        })
      ).status,
    ).toBe(401);
  });

  it('the owner exports the balance sheet and the GSTR-1 from Insights, as Excel only', async () => {
    const w = world('Insights statements');
    const month = lastMonth(),
      ym = month.slice(0, 7);
    salesOn(w, `${ym}-10`);
    await as(w.people.owner);
    const get = (report: string, format: string) =>
      exportInsights(
        new Request(
          `http://localhost:3000/insights/export?report=${report}&format=${format}&from=${month}&to=${monthEnd(month)}`,
        ),
      );
    for (const [report, name] of [
      ['bs', `balance-sheet-${monthEnd(month)}`],
      ['gstr1', `gstr-1-${month}-to-${monthEnd(month)}-draft`],
    ] as const) {
      const res = await get(report, 'xlsx');
      expect(
        res.status,
        await res
          .clone()
          .text()
          .catch(() => ''),
      ).toBe(200);
      expect(res.headers.get('content-disposition')).toContain(`${name}.xlsx`);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      expect(wb.worksheets.length).toBeGreaterThan(0);
      expect((await get(report, 'pdf')).status).toBe(400);
    }
  });

  it('Ask links the entries it read: for this outlet only, never from the answer’s words', () => {
    const outlet = { id: 'o1', name: 'Bandra' } as Outlet;
    const ctx = { me: 'p', outlet, outlets: [outlet], today: '2026-12-08' };
    expect(sourceFor(ctx, 'day_at_outlet', {})).toEqual({
      label: 'Entries, Tue 8 Dec',
      href: '/entries?from=2026-12-08&to=2026-12-08',
    });
    expect(sourceFor(ctx, 'find_transactions', { from: '2026-12-01', to: '2026-12-07', type: 'purchase' })).toEqual({
      label: 'Purchase bill, Tue 1 Dec to Mon 7 Dec',
      href: '/entries?from=2026-12-01&to=2026-12-07&type=purchase',
    });
    expect(sourceFor(ctx, 'business_summary', { from: '2026-11-01', to: '2026-11-30', outlet: 'Andheri' })).toBeNull();
    expect(sourceFor(ctx, 'money_owed', {})).toBeNull();
  });
});
