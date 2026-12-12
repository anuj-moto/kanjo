import { describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { atClock, sqlText, world, type World } from '../support/world';
import { plusDays, told, today } from '../support/views';
import { readerOffInThisFile, receiveBill } from '../support/bills';
import {
  approveCashDifference,
  closeTheDay,
  enterSettlement,
  enterUpiSettlement,
  giveVoidReason,
  readUploadedReport,
  saveBanking,
  saveCashNote,
  saveCount,
  saveSalesReport,
  saveSlip,
} from '@/app/(app)/close/actions';
import { unlockTheDay } from '@/app/(app)/today/actions';
import { placeOrders } from '@/app/(app)/orders/actions';
import { closeState, type ReportInput } from '@/server/close';
import { saveOutletAction } from '@/app/actions';
import { POST as inboundPos } from '@/app/api/inbound/pos/route';
import { emailedReport } from '@/server/pos-email';
import { dayStatus, entries, trialBalance } from '@/server/books';
import { rpc } from '@/server/db';
import { calendarDate } from '@/server/dates';

// Closing the day: the GM enters the POS report, the card slip, the banking and a blind cash count; every check must
// pass before the day closes, the close posts the day's sales, and a closed day takes no more changes. Each situation
// has an outlet of its own, since a day can be counted and closed only once. India's limits: a cash difference up to
// ₹500 posts without a note, the GM explains one up to ₹2,000, and beyond that the owner approves it.

readerOffInThisFile();

const day = () => today();
// A day at an Indian restaurant: gross ₹1,65,000 includes ₹7,700 of GST (₹3,850 each of CGST and SGST); guests paid
// ₹1,61,700 after ₹3,300 of discounts, ₹50,000 of it by UPI and ₹28,000 by bank transfer.
const REPORT: ReportInput = {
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
  upi: '50,000',
  transfer: '28,000',
  guestCredit: '',
  voids: [{ item: 'Butter chicken', amount: '450' }],
};
async function enterReport(w: World, input: ReportInput = REPORT, file?: File) {
  await as(w.people.gm);
  const fd = new FormData();
  fd.set('input', JSON.stringify(input));
  fd.set('date', day());
  if (file) fd.set('file', file);
  return saveSalesReport(fd);
}
const expectedCash = (w: World) => rpc<number>('service', 'expected_cash', { p_outlet: w.outlet, p_date: day() });
const gates = async (w: World) =>
  Object.fromEntries((await closeState(w.people.gm.id, w.outlet, day())).gates.map((g) => [g.key, g.ok]));
/** Report, void reason, slip and banking done, ready for the cash count. */
async function readyToCount(w: World) {
  expect(await enterReport(w)).toMatchObject({ ok: true });
  const [v] = (await closeState(w.people.gm.id, w.outlet, day())).voids;
  expect(await giveVoidReason(v!.ref, 'Guest sent it back, cold')).toMatchObject({ ok: true });
  expect(await saveSlip(day(), '52,200')).toMatchObject({ ok: true });
  expect(await saveBanking(day(), '20,000', 'HDFC-DEP-0042')).toMatchObject({ ok: true });
}
/** The cash counted short by this many rupees. */
async function countShort(w: World, shortRupees: number) {
  const expected = await expectedCash(w);
  return saveCount(day(), String((expected - shortRupees * 100) / 100));
}

describe('Closing the day', () => {
  it('a clean day: report, void reason, slip, banking and an exact count; the day closes, posts its sales and banking, and the owner and the accountant are told', async () => {
    const w = world('Close clean');
    await readyToCount(w);
    expect(await gates(w)).toMatchObject({
      report: true,
      split: true,
      slip: true,
      voids: true,
      exceptions: true,
      deliveries: true,
      cash: false,
    });
    expect(await countShort(w, 0)).toMatchObject({ ok: true, difference: 0 });
    expect(Object.values(await gates(w)).every(Boolean)).toBe(true);
    expect(await closeTheDay(day())).toMatchObject({ ok: true });

    const posted = await entries({ personId: w.people.accountant.id }, w.outlet, { date: day() });
    expect(posted.map((e) => e.entry_type)).toEqual(expect.arrayContaining(['sales', 'banking']));
    expect(posted.some((e) => e.entry_type === 'cash_count')).toBe(false); // nothing over or short
    const sales = posted.find((e) => e.entry_type === 'sales')!;
    // Gross ₹1,65,000 includes ₹7,700 of GST, which isn't the restaurant's income: CGST and SGST each to their own
    // account. Discounts are shown apart. UPI waits in UPI clearing until it settles; bank transfers are in the bank.
    const line = (code: string) => sales.journal_lines.find((l) => l.account_code === code);
    expect(line('4000')?.credit_kobo).toBe(15_730_000);
    expect(line('2310')?.credit_kobo).toBe(385_000);
    expect(line('2320')?.credit_kobo).toBe(385_000);
    expect(line('2300')).toBeUndefined();
    expect(line('4900')?.debit_kobo).toBe(330_000);
    expect(line('1015')?.debit_kobo).toBe(5_000_000);
    expect(line('1020')?.debit_kobo).toBe(2_800_000);
    expect(await told(w, 'owner', /closed/i)).toBe(true);
    expect(await told(w, 'accountant', /closed/i)).toBe(true);
    expect((await closeState(w.people.owner.id, w.outlet, day())).close).toMatchObject({ clean: true });

    // The books still balance, and a closed day takes no more changes.
    const tb = await trialBalance({ personId: w.people.accountant.id }, w.outlet);
    expect(tb.reduce((t, r) => t + r.debit_kobo, 0)).toBe(tb.reduce((t, r) => t + r.credit_kobo, 0));
    expect((await saveSlip(day(), '52,000')).ok).toBe(false);
    expect((await closeTheDay(day())).ok).toBe(false);

    // The bank settles the card sales: received plus fees must equal them. The day waits for its UPI, then is final.
    await as(w.people.accountant);
    expect(await enterSettlement(day(), '51,000', '500', 'HDFC-SET-1')).toEqual({
      ok: false,
      message: 'Received plus fees must equal the day’s card sales.',
    });
    expect(await enterSettlement(day(), '51,678', '522', 'HDFC-SET-1')).toMatchObject({ ok: true });
    expect((await dayStatus({ personId: w.people.accountant.id }, w.outlet, day())).state).not.toBe('final');
    expect(await enterUpiSettlement(day(), '50,001', '', 'UPI-1')).toEqual({
      ok: false,
      message: 'Received plus fees must equal the day’s UPI sales.',
    });
    expect(await enterUpiSettlement(day(), '50,000', '', 'UPI-1')).toMatchObject({ ok: true });
    expect((await dayStatus({ personId: w.people.accountant.id }, w.outlet, day())).state).toBe('final');
    expect(await enterUpiSettlement(day(), '50,000', '', 'UPI-1')).toMatchObject({ ok: false });
    // UPI clearing is empty again: what the day's UPI sales put in, the settlement took out to the bank.
    const after = await trialBalance({ personId: w.people.accountant.id }, w.outlet);
    const upiClearing = after.find((r) => r.account_code === '1015');
    expect((upiClearing?.debit_kobo ?? 0) - (upiClearing?.credit_kobo ?? 0)).toBe(0);
  });

  it('a count short by ₹500 or less needs no note: the day closes and the difference is booked', async () => {
    const w = world('Close small');
    await readyToCount(w);
    expect(await countShort(w, 500)).toMatchObject({ ok: true, difference: -50_000 });
    expect((await gates(w)).cash).toBe(true);
    expect(await closeTheDay(day())).toMatchObject({ ok: true });
    const posted = await entries({ personId: w.people.owner.id }, w.outlet, { date: day() });
    expect(
      posted.find((e) => e.entry_type === 'cash_count')?.journal_lines.find((l) => l.account_code === '1000')
        ?.credit_kobo,
    ).toBe(50_000);
  });

  it('a count short by more than ₹500 needs the GM to say why before the day closes, and the day is not clean', async () => {
    const w = world('Close short');
    await readyToCount(w);
    expect(await countShort(w, 800)).toMatchObject({ ok: true, difference: -80_000 });
    expect((await gates(w)).cash).toBe(false);
    expect((await closeTheDay(day())).ok).toBe(false);
    expect(await saveCashNote(day(), 'Change given wrongly on table 4')).toMatchObject({ ok: true });
    expect(await closeTheDay(day())).toMatchObject({ ok: true });
    const posted = await entries({ personId: w.people.owner.id }, w.outlet, { date: day() });
    expect(
      posted.find((e) => e.entry_type === 'cash_count')?.journal_lines.find((l) => l.account_code === '1000')
        ?.credit_kobo,
    ).toBe(80_000);
    expect((await closeState(w.people.owner.id, w.outlet, day())).close).toMatchObject({ clean: false });
  });

  it('a count short by more than ₹2,000 also needs the owner: they are told, the GM cannot approve it, the owner does', async () => {
    const w = world('Close big short');
    await readyToCount(w);
    expect(await countShort(w, 2500)).toMatchObject({ ok: true, difference: -250_000 });
    expect(await saveCashNote(day(), 'Till drawer jammed, counting again tomorrow')).toMatchObject({ ok: true });
    expect((await gates(w)).cash).toBe(false);
    expect(await told(w, 'owner', /cash/i)).toBe(true);
    expect(await approveCashDifference(day())).toEqual({
      ok: false,
      message: 'Only the owner approves a cash difference this size.',
    });
    await as(w.people.owner);
    expect(await approveCashDifference(day())).toMatchObject({ ok: true });
    await as(w.people.gm);
    expect(await closeTheDay(day())).toMatchObject({ ok: true });
  });

  it("the day can't close while a bill waits on a decision, a delivery is still expected, the payment split doesn't add up, or the slip differs from the card total", async () => {
    const w = world('Close blocked');
    // A bill from today stopped for the GM (dated ten days back), and an approved order still expected.
    await receiveBill({
      by: w.people.receiver,
      supplierId: w.suppliers.veg,
      billDate: plusDays(calendarDate(), -10),
      lines: [['Garlic (kg)', 10, 200]],
    });
    await as(w.people.owner);
    const o = await placeOrders({
      forDate: day(),
      requestId: null,
      note: '',
      groups: [{ supplierId: w.suppliers.fish, items: [{ item: 'Pomfret (kg)', qty: '4' }] }],
    });
    expect(o.kind).toBe('sent');
    // Card, cash, UPI and bank transfers come to ₹1,51,700, not the ₹1,61,700 billed after discounts.
    expect(await enterReport(w, { ...REPORT, transfer: '18,000', voids: [] })).toMatchObject({ ok: true });
    await saveSlip(day(), '51,700');
    await countShort(w, 0);
    expect(await gates(w)).toMatchObject({ exceptions: false, deliveries: false, split: false, slip: false });
    expect((await closeTheDay(day())).ok).toBe(false);
  });

  it('a report that prints gross before tax, with a ₹1 round-off, is read that way and closes; the round-off goes into sales', async () => {
    const w = world('Close before tax');
    // Gross ₹1,57,300 before ₹7,700 of GST; guests paid ₹1,61,701: the GST on, ₹3,300 of discounts off, ₹1 of round-off.
    expect(await enterReport(w, { ...REPORT, gross: '1,57,300', cash: '31,501' })).toMatchObject({ ok: true });
    const s = await closeState(w.people.gm.id, w.outlet, day());
    expect(s.report).toMatchObject({ gross_read: 'before_tax', round_off_kobo: 100, gross_kobo: 16_500_100 });
    expect(await giveVoidReason(s.voids[0]!.ref, 'Guest sent it back, cold')).toMatchObject({ ok: true });
    expect(await saveSlip(day(), '52,200')).toMatchObject({ ok: true });
    expect(await countShort(w, 0)).toMatchObject({ ok: true, difference: 0 });
    expect(Object.values(await gates(w)).every(Boolean)).toBe(true);
    expect(await closeTheDay(day())).toMatchObject({ ok: true });
    const sales = (await entries({ personId: w.people.accountant.id }, w.outlet, { date: day() })).find(
      (e) => e.entry_type === 'sales',
    )!;
    const line = (code: string) => sales.journal_lines.find((l) => l.account_code === code);
    expect(line('4000')?.credit_kobo).toBe(15_730_100);
    expect(line('2310')?.credit_kobo).toBe(385_000);
    expect(line('2320')?.credit_kobo).toBe(385_000);
    expect(line('1000')?.debit_kobo).toBe(3_150_100);
  });

  it('the report needs its gross sales, an amount must be readable, and only the GM or the owner enters it', async () => {
    const w = world('Close who');
    expect(await enterReport(w, { ...REPORT, gross: '' })).toMatchObject({
      ok: false,
      message: 'Type the gross sales.',
    });
    expect(await enterReport(w, { ...REPORT, card: '52.2' })).toMatchObject({
      ok: false,
      message: 'The card total "52.2" is unclear. Type it as printed, like 39,12,000.',
    });
    await as(w.people.accountant);
    const fd = new FormData();
    fd.set('input', JSON.stringify(REPORT));
    fd.set('date', day());
    expect(await saveSalesReport(fd)).toEqual({ ok: false, message: 'Only the GM or the owner closes the day.' });
  });

  it('a POS report file is read into text and kept with the report', async () => {
    const w = world('Close upload');
    const text = 'Gross Sales  1,65,000.00\nDiscounts  3,300.00\nCard  52,200.00\nCash  31,500.00\nUPI  78,000.00\n';
    await as(w.people.gm);
    const fd = new FormData();
    fd.set('file', new File([text], 'day-end-report.txt', { type: 'text/plain' }));
    expect(await readUploadedReport(fd)).toMatchObject({
      ok: true,
      kind: 'text',
      text: expect.stringContaining('Gross Sales'),
    });
    expect(
      await enterReport(
        w,
        { ...REPORT, source: 'upload', raw: text, voids: [] },
        new File([text], 'day-end-report.txt', { type: 'text/plain' }),
      ),
    ).toMatchObject({ ok: true });
    expect((await closeState(w.people.gm.id, w.outlet, day())).report).toMatchObject({ source: 'upload' });
  });

  it('a POS report that came by email waits on Close the day; the GM checks and saves it as the day’s report, and it isn’t offered again', async () => {
    const w = world('Close email');
    const tag = `POS CLOSE ${w.outlet.slice(0, 6).toUpperCase()}`;
    await as(w.people.owner);
    const details = new FormData();
    details.set('posTag', tag);
    expect(await saveOutletAction(null, details)).toEqual({ ok: true });
    const text = [
      tag,
      'Gross Sales 1,65,000.00',
      'Discounts 3,300.00',
      'Card 52,200.00',
      'Cash 31,500.00',
      'UPI 78,000.00',
    ].join('\n');
    const env = process.env as Record<string, string>;
    const auth = `Basic ${Buffer.from(`${env.POSTMARK_INBOUND_USER}:${env.POSTMARK_INBOUND_PASSWORD}`).toString('base64')}`;
    const res = await inboundPos(
      new Request('http://localhost:3000/api/inbound/pos', {
        method: 'POST',
        headers: { authorization: auth },
        body: JSON.stringify({ From: 'reports@pos.test', Subject: 'Day end report', TextBody: text }),
      }),
    );
    expect(await res.text()).toBe('stored and filed');

    const e = (await emailedReport(w.people.gm.id, w.outlet, day()))!;
    expect(e.raw_text).toContain('Gross Sales 1,65,000.00');
    await as(w.people.gm);
    const fd = new FormData();
    fd.set('date', day());
    fd.set('emailId', String(e.id));
    fd.set('input', JSON.stringify({ ...REPORT, source: 'email', raw: e.raw_text, cgst: '', sgst: '', voids: [] }));
    expect(await saveSalesReport(fd)).toMatchObject({ ok: true });
    expect((await closeState(w.people.gm.id, w.outlet, day())).report).toMatchObject({
      source: 'email',
      gross_kobo: 16_500_000,
    });
    expect(await emailedReport(w.people.gm.id, w.outlet, day())).toBeNull();
    // The same email can't be used twice.
    expect(await saveSalesReport(fd)).toMatchObject({ ok: false, message: expect.stringMatching(/already been used/) });
  });

  it('a locked past day can be unlocked only by the owner, with a reason; the GM and the accountant are told', async () => {
    const w = world('Close unlock');
    const past = plusDays(today(), -3);
    // Something posted that evening (India time), so the day exists and locked at 11:00 the next morning.
    atClock(
      `${past} 20:00+05:30`,
      `select public.post_entry(${sqlText(w.outlet)}, ${sqlText(past)}, 'cost', 'Diesel', ${sqlText(`diesel:${w.outlet}`)},
      '[{"account":"6100","debit":480000},{"account":"1000","credit":480000}]', 'posting-1.0', ${sqlText(w.people.owner.id)});`,
    );
    expect((await dayStatus({ personId: w.people.owner.id }, w.outlet, past)).acceptsEntries).toBe(false);
    await as(w.people.gm);
    expect(await unlockTheDay(past, 'Late bill from Vashi market')).toEqual({
      ok: false,
      message: 'Only the owner can unlock a day.',
    });
    await as(w.people.owner);
    expect((await unlockTheDay(past, 'Late')).ok).toBe(false);
    expect(await unlockTheDay(past, 'Late bill from Vashi market')).toMatchObject({ ok: true });
    expect((await dayStatus({ personId: w.people.owner.id }, w.outlet, past)).acceptsEntries).toBe(true);
    expect(await told(w, 'gm', /unlock/i)).toBe(true);
    expect(await told(w, 'accountant', /unlock/i)).toBe(true);
  });
});
