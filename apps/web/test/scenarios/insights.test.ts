import { beforeAll, describe, expect, it } from 'vitest';
import { rangeFor } from '@kanjo/core';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { today } from '../support/views';
import { closeTheDay, saveBanking, saveCount, saveSalesReport, saveSlip } from '@/app/(app)/close/actions';
import { sendCost } from '@/app/(app)/record/actions';
import { GET as exportReport } from '@/app/(app)/insights/export/route';
import { GET as exportMonth } from '@/app/(app)/reconcile/month/export/route';
import { insights } from '@/server/insights';
import { trialBalance } from '@/server/books';
import { rpc, select } from '@/server/db';

// Insights and exports: after a full day (bills, a cost, the close), the owner's Insights add up to exactly what the books
// say, and their Excel and PDF exports come out; nobody else gets them. Amounts are rupees.

readerOffInThisFile();

let w: World;
beforeAll(async () => {
  w = world('Insights');
  await receiveBill({ by: w.people.receiver, supplierId: w.suppliers.veg, lines: [['Tomatoes (crate)', 10, 900]] });
  await receiveBill({
    by: w.people.receiver,
    supplierId: w.suppliers.veg,
    mode: 'cash',
    lines: [['Capsicum (kg)', 20, 150]],
  });
  await as(w.people.owner);
  await sendCost({
    line: 'diesel 4800 bank',
    what: 'Diesel',
    amount: '4800',
    head: '6100',
    headSource: 'words',
    paidBy: 'bank',
  });
  await as(w.people.gm);
  const fd = new FormData();
  fd.set('date', today());
  fd.set(
    'input',
    JSON.stringify({
      source: 'typed',
      raw: '',
      gross: '1,65,000',
      discounts: '3,300',
      cgst: '3,850',
      sgst: '3,850',
      vat: '',
      service: '',
      covers: '142',
      bills: '58',
      card: '52,200',
      cash: '31,500',
      upi: '78,000',
      transfer: '',
      guestCredit: '',
      voids: [],
    }),
  );
  await saveSalesReport(fd);
  await saveSlip(today(), '52,200');
  await saveBanking(today(), '20,000', 'HDFC-DEP-7');
  const expected = await rpc<number>('service', 'expected_cash', { p_outlet: w.outlet, p_date: today() });
  await saveCount(today(), String(expected / 100));
  const closed = await closeTheDay(today());
  if (!closed.ok) throw new Error(closed.message);
});

const url = (q: string) => new Request(`http://localhost:3000/insights/export?${q}`);

describe('Insights and exports', () => {
  it("Insights' net sales, cost of sales, running costs and profit are the books' own figures", async () => {
    const d = await insights(w.people.owner.id, w.outlet, rangeFor('custom', today(), { from: today(), to: today() }));
    expect(d.totals).toMatchObject({
      netSales: 15_400_000,
      costOfSales: 1_200_000,
      operating: 480_000,
      profit: 13_720_000,
    });
    // The same from the trial balance.
    const tb = await trialBalance({ personId: w.people.accountant.id }, w.outlet);
    const net = (code: string) => {
      const r = tb.find((x) => x.account_code === code);
      return (r?.credit_kobo ?? 0) - (r?.debit_kobo ?? 0);
    };
    expect(net('4000') + net('4900')).toBe(d.totals.netSales);
    expect(-net('5000')).toBe(d.totals.costOfSales);
    // Cash and bank at the end match the books' balances.
    const balance = (account: string) =>
      rpc<number>('service', 'account_balance', {
        p_outlet: w.outlet,
        p_account: account,
        p_through: today(),
        p_supplier: null,
      });
    expect(d.closing).toEqual({ cash: Number(await balance('1000')), bank: Number(await balance('1020')) });
  });

  it('the owner downloads each report as Excel and as PDF, and each download is noted in the activity log', async () => {
    await as(w.people.owner);
    for (const report of ['summary', 'transactions', 'suppliers', 'trial']) {
      const xlsx = await exportReport(url(`report=${report}&format=xlsx&from=${today()}&to=${today()}`));
      expect(xlsx.status, `${report} as Excel`).toBe(200);
      expect(xlsx.headers.get('content-type')).toContain('spreadsheetml');
      expect(
        Buffer.from(await xlsx.arrayBuffer())
          .subarray(0, 2)
          .toString(),
      ).toBe('PK');
    }
    const pdf = await exportReport(url(`report=summary&format=pdf&from=${today()}&to=${today()}`));
    expect(pdf.status).toBe(200);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe('%PDF');
    const logged = await select<{ action: string }>(
      'service',
      `audit_log?select=action&actor=eq.${w.people.owner.id}&action=eq.export`,
    );
    expect(logged.length).toBe(5);
  }, 90_000);

  it("the GM, and the owner viewing as someone, can't export; a period that ends before it starts is refused", async () => {
    await as(w.people.gm);
    expect((await exportReport(url(`report=summary&format=xlsx&from=${today()}&to=${today()}`))).status).toBe(403);
    await as(w.people.owner, { viewAs: w.people.accountant });
    expect((await exportReport(url(`report=summary&format=xlsx&from=${today()}&to=${today()}`))).status).toBe(403);
    await as(w.people.owner);
    expect((await exportReport(url(`report=summary&format=xlsx&from=${today()}&to=2020-01-01`))).status).toBe(400);
  });

  it("the accountant downloads the month's purchases sheet; the GM can't", async () => {
    await as(w.people.accountant);
    const res = await exportMonth(
      new Request(`http://localhost:3000/reconcile/month/export?month=${today().slice(0, 7)}-01`),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/purchases-\d{4}-\d{2}-draft\.csv/);
    expect(await res.text()).toContain(w.supplierNames.veg);
    await as(w.people.gm);
    expect((await exportMonth(new Request('http://localhost:3000/reconcile/month/export'))).status).toBe(403);
  });
});
