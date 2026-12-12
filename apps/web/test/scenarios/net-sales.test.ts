import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatRupees, perCover, rangeFor, reportNetSales } from '@kanjo/core';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { noticesOf, today } from '../support/views';
import { readerOffInThisFile } from '../support/bills';
import { closeTheDay, giveVoidReason, saveCount, saveSalesReport, saveSlip } from '@/app/(app)/close/actions';
import { closeState, dayNumbers, type ReportInput } from '@/server/close';
import { dayFigures, entries, trialBalance } from '@/server/books';
import { insights, weekGlance } from '@/server/insights';
import { summaryXlsx } from '@/server/reports/xlsx';
import { runTool } from '@/server/ask/tools';
import { rpc } from '@/server/db';

// One meaning of net sales: food and drink sales after discounts, before GST, VAT and service charge. A day with all of
// it (CGST, SGST, VAT on liquor, service charge, a discount, UPI and bank transfers, and a ₹1 round-off) closes, and every
// place that shows net sales shows the same figure, the ledger's 4000 less 4900: Today, the close, Last night, Insights,
// the week at a glance, the Excel export, Ask and the owner's "Day closed" note. Service charge is its own line and in
// profit; taxes never are.

readerOffInThisFile();

// Gross ₹2,10,000 with ₹4,750 each of CGST and SGST, ₹3,000 of VAT and ₹9,500 of service charge in it; ₹4,000 of
// discounts. Guests paid ₹2,05,999: a rupee short of the bills, the round-off.
const REPORT: ReportInput = {
  source: 'typed',
  raw: '',
  gross: '2,10,000',
  discounts: '4,000',
  cgst: '4,750',
  sgst: '4,750',
  vat: '3,000',
  service: '9,500',
  covers: '96',
  bills: '31',
  card: '80,000',
  cash: '40,000',
  upi: '60,000',
  transfer: '25,999',
  guestCredit: '',
  voids: [{ item: 'Kingfisher pint', amount: '380' }],
};
// 2,09,999 (gross with the round-off) less 12,500 of taxes, 9,500 of service charge and 4,000 of discounts.
const NET = 18_399_900;

let w: World;
beforeAll(async () => {
  w = world('Net sales');
  await as(w.people.gm);
  const fd = new FormData();
  fd.set('date', today());
  fd.set('input', JSON.stringify(REPORT));
  expect(await saveSalesReport(fd)).toMatchObject({ ok: true });
  const [v] = (await closeState(w.people.gm.id, w.outlet, today())).voids;
  expect(await giveVoidReason(v!.ref, 'Poured flat, replaced')).toMatchObject({ ok: true });
  expect(await saveSlip(today(), '80,000')).toMatchObject({ ok: true });
  const expected = await rpc<number>('service', 'expected_cash', { p_outlet: w.outlet, p_date: today() });
  expect(await saveCount(today(), String(expected / 100))).toMatchObject({ ok: true, difference: 0 });
  expect(await closeTheDay(today())).toMatchObject({ ok: true });
});

describe('Net sales mean one thing everywhere', () => {
  it('the books: 4000 less 4900, with each tax and the service charge on their own accounts', async () => {
    const tb = await trialBalance({ personId: w.people.accountant.id }, w.outlet);
    const credit = (code: string) => {
      const r = tb.find((x) => x.account_code === code);
      return (r?.credit_kobo ?? 0) - (r?.debit_kobo ?? 0);
    };
    expect(credit('4000') + credit('4900')).toBe(NET);
    expect({
      cgst: credit('2310'),
      sgst: credit('2320'),
      vat: credit('2330'),
      service: credit('4100'),
      old: credit('2300'),
    }).toEqual({ cgst: 475_000, sgst: 475_000, vat: 300_000, service: 950_000, old: 0 });
    // UPI waits in clearing; bank transfers are in the bank (the day's own sales entry: the bank also holds the opening).
    const sales = (await entries({ personId: w.people.accountant.id }, w.outlet, { date: today() })).find(
      (e) => e.entry_type === 'sales',
    )!;
    const debit = (code: string) =>
      sales.journal_lines.filter((l) => l.account_code === code).reduce((t, l) => t + l.debit_kobo, 0);
    expect({ upi: debit('1015'), bank: debit('1020') }).toEqual({ upi: 6_000_000, bank: 2_599_900 });
  });

  it('Today, the close and Last night', async () => {
    const day = dayFigures(await entries({ personId: w.people.owner.id }, w.outlet, { date: today() }));
    expect(day.sales).toMatchObject({ net: NET, service: 950_000, upi: 6_000_000 });
    const close = await closeState(w.people.owner.id, w.outlet, today());
    const r = close.report!;
    const fromReport = reportNetSales({
      gross: r.gross_kobo,
      discounts: r.discounts_kobo,
      taxesAndService: r.taxes_kobo,
      service: r.service_charge_kobo,
    });
    expect(fromReport).toBe(NET);
    const night = (await dayNumbers(w.people.owner.id, w.outlet, today())).report!;
    expect(
      reportNetSales({
        gross: night.gross_kobo,
        discounts: night.discounts_kobo,
        taxesAndService: night.taxes_kobo,
        service: night.service_charge_kobo,
      }),
    ).toBe(NET);
  });

  it('Insights, its profit with the service charge in it, spend per cover, and the week at a glance', async () => {
    const d = await insights(w.people.owner.id, w.outlet, rangeFor('custom', today(), { from: today(), to: today() }));
    expect(d.totals).toMatchObject({ netSales: NET, serviceCharge: 950_000, profit: NET + 950_000 });
    expect(d.totals.avgSpend).toBe(perCover(NET, 96));
    const week = await weekGlance(w.people.owner.id, w.outlet);
    expect(week.thisWeek).toBe(NET);
  });

  it('the Excel export', async () => {
    const d = await insights(w.people.owner.id, w.outlet, rangeFor('custom', today(), { from: today(), to: today() }));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await summaryXlsx(
        { outlet: w.name, from: today(), to: today(), by: 'Vikram', at: new Date() },
        d,
      )) as unknown as ArrayBuffer,
    );
    const s = wb.getWorksheet('Summary')!;
    expect(s.getCell('B6').value).toBe(NET / 100);
    expect(s.getCell('A7').value).toBe('Service charge');
    expect(s.getCell('B7').value).toBe(9_500);
  });

  it('Ask, and the owner\'s "Day closed" note', async () => {
    const outlet = { id: w.outlet, name: w.name };
    const out = await runTool(
      { me: w.people.owner.id, outlet, outlets: [outlet], today: today() } as Parameters<typeof runTool>[0],
      'day_at_outlet',
      { date: today() },
    );
    expect(out.isError).toBe(false);
    const sales = JSON.parse(out.content).sales;
    expect(sales).toMatchObject({
      net_sales: formatRupees(NET),
      service_charge: formatRupees(950_000),
      taxes: { cgst: formatRupees(475_000), sgst: formatRupees(475_000), vat: formatRupees(300_000) },
    });
    const note = (await noticesOf(w, 'owner')).find((n) => /^Day closed/.test(n.title));
    expect(note?.body).toContain(`Net sales ${formatRupees(NET)}`);
  });
});
