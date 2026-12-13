import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { atClock, sqlText, world } from '../support/world';
import { told, today, waitingFor } from '../support/views';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import { decide, propose } from '@/app/(app)/adjustments/actions';
import {
  explainDifference,
  matchStatementLine,
  pasteStatement,
  saveBankBalance,
  saveStockCount,
  saveSupplierStatement,
  signTheMonth,
} from '@/app/(app)/reconcile/actions';
import { paySupplier } from '@/app/(app)/payments/actions';
import { listAdjustments } from '@/server/adjustments';
import { bankView, reconItems } from '@/server/accountant';
import { entries } from '@/server/books';

// The books and the accountant: corrections go in as adjustments the owner approves; the bank and suppliers' statements
// are checked against the books, and any difference waits until it's explained; a month is signed off by the
// accountant and then the owner, after which nothing more can be posted into it. Amounts are rupees.

readerOffInThisFile();

const lines = (account: string, otherAccount: string, rupees: string) => [
  { account, supplierId: '', debit: rupees, credit: '' },
  { account: otherAccount, supplierId: '', debit: '', credit: rupees },
];

describe('Adjustments', () => {
  const w = world('Adjustments');

  it('the accountant proposes a correction with a reason; the owner is told, approves it, and it is posted', async () => {
    await as(w.people.accountant);
    expect(await propose('Cleaning bought from the till, missed on the day', lines('6800', '1000', '5000'))).toEqual({
      ok: true,
    });
    const a = (await listAdjustments(w.people.owner.id, w.outlet)).find((x) => x.reason.startsWith('Cleaning bought'))!;
    expect(a.status).toBe('proposed');
    expect((await waitingFor(w, 'owner')).adjustments.map((x) => x.id)).toContain(a.id);
    expect(await told(w, 'owner', /adjustment/i)).toBe(true);
    expect(await decide(a.id, true, '')).toEqual({ ok: false, message: 'Only the owner approves adjustments.' });
    await as(w.people.owner);
    expect(await decide(a.id, true, '')).toEqual({ ok: true });
    const posted = (await listAdjustments(w.people.owner.id, w.outlet)).find((x) => x.id === a.id)!;
    expect(posted.status).toBe('posted');
    const e = (await entries({ personId: w.people.accountant.id }, w.outlet)).find((x) => x.id === posted.entry_id)!;
    expect(e.entry_type).toBe('adjustment');
  });

  it("an adjustment must balance and say why; turning one down needs a reason; the GM can't propose one", async () => {
    await as(w.people.accountant);
    expect(
      (
        await propose('Unbalanced on purpose', [
          { account: '6800', supplierId: '', debit: '5000', credit: '' },
          { account: '1000', supplierId: '', debit: '', credit: '4000' },
        ])
      ).ok,
    ).toBe(false);
    expect((await propose('Fix', lines('6800', '1000', '1000'))).ok).toBe(false);
    expect(await propose('Laundry paid from the till', lines('6800', '1000', '3000'))).toEqual({ ok: true });
    const a = (await listAdjustments(w.people.owner.id, w.outlet)).find(
      (x) => x.reason === 'Laundry paid from the till',
    )!;
    await as(w.people.owner);
    expect((await decide(a.id, false, '')).ok).toBe(false);
    expect(await decide(a.id, false, 'Already in the books on Monday')).toEqual({ ok: true });
    await as(w.people.gm);
    expect(await propose('Something', lines('6800', '1000', '1000'))).toEqual({
      ok: false,
      message: 'Only the accountant or the owner proposes adjustments.',
    });
  });
});

describe('The bank and supplier statements', () => {
  const w = world('Reconcile');

  it('a bank balance that agrees with the books is noted; one that differs waits for an explanation', async () => {
    await as(w.people.accountant);
    expect(await saveBankBalance(today(), '1,00,00,000', '')).toEqual({ ok: true, note: 'Agrees with the books' });
    expect(await saveBankBalance(today(), '99,90,000', 'Per the app at noon')).toEqual({
      ok: true,
      note: 'Differs from the books: it waits for an explanation',
    });
    const item = (await reconItems(w.people.accountant.id, w.outlet)).find(
      (r) => r.kind === 'bank_balance' && r.status === 'open',
    )!;
    expect(item.difference_kobo).toBe(-1_000_000);
    expect((await waitingFor(w, 'accountant')).differences.map((d) => d.id)).toContain(item.id);
    expect((await explainDifference(item.id, 'Bank')).ok).toBe(false);
    expect(await explainDifference(item.id, 'SMS alert and stamp duty charges, posting as a cost')).toMatchObject({
      ok: true,
    });
    expect((await reconItems(w.people.accountant.id, w.outlet)).find((r) => r.id === item.id)?.status).toBe(
      'explained',
    );
  });

  it('a payment the owner made is matched to its line on the bank statement, and only to a line of the same amount', async () => {
    const { documentId } = await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.fish,
      lines: [['Surmai (kg)', 20, 640]],
    });
    await as(w.people.owner);
    const fd = new FormData();
    fd.set('key', randomUUID());
    fd.set('supplierId', w.suppliers.fish);
    fd.set('method', 'bank');
    fd.set('reference', 'NEFT-1102');
    fd.set('allocations', JSON.stringify([{ documentId, amount: '12,800' }]));
    expect(await paySupplier(fd)).toEqual({ ok: true });
    await as(w.people.accountant);
    const day = today().split('-').reverse().join('/');
    expect(
      await pasteStatement(
        `Date,Description,Amount,Reference\n${day},NEFT to Konkan Coast Seafood,"-12,800",NEFT-1102\n${day},NEFT to someone,"-9,000",NEFT-1103`,
      ),
    ).toMatchObject({ ok: true });
    const view = await bankView(w.people.accountant.id, w.outlet);
    const payment = view.uncleared.find((p) => p.amount_kobo === 1_280_000)!;
    const right = view.lines.find((l) => l.reference === 'NEFT-1102')!,
      wrong = view.lines.find((l) => l.reference === 'NEFT-1103')!;
    expect((await matchStatementLine(wrong.id, payment.id)).ok).toBe(false);
    expect(await matchStatementLine(right.id, payment.id)).toEqual({ ok: true });
    expect((await bankView(w.people.accountant.id, w.outlet)).uncleared.some((p) => p.id === payment.id)).toBe(false);
    // Pasting the same statement again adds nothing twice.
    expect(
      await pasteStatement(
        `Date,Description,Amount,Reference\n${day},NEFT to Konkan Coast Seafood,"-12,800",NEFT-1102`,
      ),
    ).toMatchObject({ ok: true, note: expect.stringMatching(/0 new lines/) });
  });

  it("a supplier's statement that differs from what the books say is owed waits for an explanation, and the owner is told", async () => {
    await as(w.people.accountant);
    expect(await saveSupplierStatement(w.suppliers.veg, today(), '15,000', 'Statement from Ramesh')).toMatchObject({
      ok: true,
    });
    expect(
      (await reconItems(w.people.accountant.id, w.outlet)).some(
        (r) => r.kind === 'supplier_statement' && r.status === 'open',
      ),
    ).toBe(true);
    expect(await told(w, 'owner', /statement|differ/i)).toBe(true);
  });

  it("the GM doesn't reconcile", async () => {
    await as(w.people.gm);
    expect(await saveBankBalance(today(), '1', '')).toEqual({
      ok: false,
      message: 'Only the accountant or the owner reconciles.',
    });
  });
});

describe('Signing off a month', () => {
  const w = world('Month sign-off');
  const month = (() => {
    const d = new Date(`${today()}T12:00:00Z`);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return d.toISOString().slice(0, 10);
  })();
  const mid = `${month.slice(0, 8)}15`;

  it("last month is signed by the accountant first, then the owner; the month still running can't be signed", async () => {
    // A quiet day of last month in the books: a diesel cost posted that evening, long since locked.
    atClock(
      `${mid} 20:00+05:30`,
      `select public.post_entry(${sqlText(w.outlet)}, ${sqlText(mid)}, 'cost', 'Diesel', ${sqlText(`diesel:${w.outlet}`)},
      '[{"account":"6100","debit":4800000},{"account":"1000","credit":4800000}]', 'posting-1.0', ${sqlText(w.people.owner.id)});`,
    );
    // Not before the stock is counted, or said plainly not to be.
    await as(w.people.accountant);
    expect(await signTheMonth(month)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/stock isn.t counted/),
    });
    expect(await saveStockCount(month, false, '', 'This outlet keeps no stock')).toMatchObject({ ok: true });
    await as(w.people.owner);
    expect(await signTheMonth(month)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/accountant signs first/i),
    });
    await as(w.people.accountant);
    expect(await signTheMonth(`${today().slice(0, 8)}01`)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/hasn.t ended/),
    });
    expect(await signTheMonth(month)).toEqual({ ok: true });
    expect(await told(w, 'owner', /month|sign/i)).toBe(true);
    await as(w.people.owner);
    expect(await signTheMonth(month)).toEqual({ ok: true });
  });

  it('once signed off, nothing more can be posted into that month', () => {
    expect(() =>
      atClock(
        `${mid} 21:00+05:30`,
        `select public.post_entry(${sqlText(w.outlet)}, ${sqlText(mid)}, 'cost', 'Late diesel', ${sqlText(`late:${w.outlet}`)},
      '[{"account":"6100","debit":100000},{"account":"1000","credit":100000}]', 'posting-1.0', ${sqlText(w.people.owner.id)});`,
      ),
    ).toThrow(/signed off/);
  });
});
