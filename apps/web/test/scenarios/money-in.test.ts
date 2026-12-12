import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { parsePosText } from '@kanjo/core';
import { as } from '../support/next';
import { atClock, sqlText, world, type World } from '../support/world';
import { plusDays, told, today } from '../support/views';
import { readerOffInThisFile } from '../support/bills';
import { closeTheDay, readUploadedReport, saveCount, saveSalesReport, saveSlip } from '@/app/(app)/close/actions';
import {
  matchIncoming,
  pasteStatement,
  readPayoutFile,
  readSettlementFile,
  recordPlatformPayout,
  recordSettlements,
  savePlatformTerms,
} from '@/app/(app)/reconcile/actions';
import { bankView } from '@/server/accountant';
import { closeState, daysWithoutReport, type ReportInput } from '@/server/close';
import { entries, trialBalance } from '@/server/books';
import { moneyInView, unmatchedMoneyIn } from '@/server/money-in';
import { rpc } from '@/server/db';

// Money coming in: the day's report read from a Petpooja Excel export, with its platforms and channels; the card
// settlement read from the acquirer's file, less its fee and the GST on it; Swiggy's payout read from its annexure and
// checked order by order; both found on the bank statement. And a report replaced after the count, and days with no
// report at all.

readerOffInThisFile();

const day = () => today();
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const csv = (name: string, lines: string[]) => new File([lines.join('\n')], name, { type: 'text/csv' });

/** A Petpooja-style day-end summary, exported to Excel: figures as numbers, the sales by order type, then the payments. */
async function petpoojaExport(date: string): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Day End Summary');
  for (const row of [
    ['Petpooja', 'Day End Summary'],
    ['Date', dmy(date)],
    ['Gross sales', 105000],
    ['Total Discount', 5000],
    ['CGST @ 2.5%', 2380.95],
    ['SGST @ 2.5%', 2380.95],
    ['No. of Bills', 80],
    ['PAX', 120],
    ['Order Type'],
    ['Dine In', 50, 60000],
    ['Pick Up', 5, 4000],
    ['Swiggy', 15, 21000],
    ['Zomato', 10, 15000],
    ['Payment Type'],
    ['Cash', 20000],
    ['Card', 30000],
    ['UPI', 14000],
    ['Swiggy', 21000],
    ['Zomato', 15000],
  ])
    ws.addRow(row);
  return new File([await wb.xlsx.writeBuffer()], 'day-end.xlsx', { type: XLSX });
}

async function closeWith(w: World, input: ReportInput, card: string) {
  await as(w.people.gm);
  const fd = new FormData();
  fd.set('input', JSON.stringify(input));
  fd.set('date', day());
  expect(await saveSalesReport(fd)).toMatchObject({ ok: true });
  expect(await saveSlip(day(), card)).toMatchObject({ ok: true });
  const expected = await rpc<number>('service', 'expected_cash', { p_outlet: w.outlet, p_date: day() });
  expect(await saveCount(day(), String(expected / 100))).toMatchObject({ ok: true });
  return closeTheDay(day());
}
const balance = async (w: World, code: string) => {
  const r = (await trialBalance({ personId: w.people.accountant.id }, w.outlet)).find((x) => x.account_code === code);
  return r ? r.debit_kobo - r.credit_kobo : 0;
};

describe('Money coming in', () => {
  it('a Petpooja export with Swiggy and Zomato: read for its own day, the platforms owed in their receivables; the card settles from the acquirer’s file and Swiggy’s payout from its annexure, both found on the bank statement', async () => {
    const w = world('Money in');
    await as(w.people.gm);
    const fd = new FormData();
    fd.set('file', await petpoojaExport(day()));
    const read = await readUploadedReport(fd);
    expect(read).toMatchObject({ ok: true, kind: 'text' });
    const p = parsePosText((read as { text: string }).text);
    expect(p).toMatchObject({ profile: 'petpooja', reportDate: day(), dateRange: null });
    expect(p.fields).toMatchObject({
      swiggy: 2_100_000,
      zomato: 1_500_000,
      card: 3_000_000,
      upi: 1_400_000,
      bills: 80,
    });

    const input: ReportInput = {
      source: 'upload',
      raw: (read as { text: string }).text,
      gross: '1,05,000',
      discounts: '5,000',
      cgst: '2,380.95',
      sgst: '2,380.95',
      vat: '',
      service: '',
      covers: '120',
      bills: '80',
      card: '30,000',
      cash: '20,000',
      upi: '14,000',
      transfer: '',
      guestCredit: '',
      swiggy: '21,000',
      zomato: '15,000',
      district: '',
      channels: {
        dine_in: { sales: '60,000', orders: '50' },
        takeaway: { sales: '4,000', orders: '5' },
        swiggy: { sales: '21,000', orders: '15' },
        zomato: { sales: '15,000', orders: '10' },
      },
      voids: [],
      reportDate: p.reportDate,
      dateRange: p.dateRange,
      parser: p.parser,
    };
    // The same export for another day is refused: the report says which day it is for.
    const wrong = new FormData();
    wrong.set('input', JSON.stringify({ ...input, reportDate: plusDays(day(), -1) }));
    wrong.set('date', day());
    expect(await saveSalesReport(wrong)).toEqual({
      ok: false,
      message: `This report is for ${plusDays(day(), -1)}, not ${day()}. Use it on that day, or export the right day.`,
    });

    expect(await closeWith(w, input, '30,000')).toMatchObject({ ok: true });
    const s = await closeState(w.people.gm.id, w.outlet, day());
    expect(s.report).toMatchObject({
      parser_version: 'pos-generic@5+petpooja@1',
      swiggy_kobo: 2_100_000,
      zomato_kobo: 1_500_000,
    });
    expect(s.gates.find((g) => g.key === 'channels')).toMatchObject({ ok: true });
    const sales = (await entries({ personId: w.people.accountant.id }, w.outlet, { date: day() })).find(
      (e) => e.entry_type === 'sales',
    )!;
    expect(
      sales.journal_lines
        .filter((l) => ['1110', '1120'].includes(l.account_code))
        .map((l) => [l.account_code, l.debit_kobo]),
    ).toEqual([
      ['1110', 2_100_000],
      ['1120', 1_500_000],
    ]);

    // The acquirer's settlement file: today's card, less a ₹540 fee and ₹97.20 of GST on it.
    await as(w.people.accountant);
    const utr = `AXS${w.outlet.slice(0, 6)}`;
    const sf = new FormData();
    sf.set('channel', 'card');
    sf.set(
      'file',
      csv('settlement.csv', [
        'Transaction Date,Settlement Date,UTR No,Payment Mode,Transaction Amount,MDR,GST on MDR,Net Amount',
        `${dmy(day())},${dmy(day())},${utr},Card,"30,000.00",540.00,97.20,29362.80`,
      ]),
    );
    const preview = await readSettlementFile(sf);
    expect(preview).toMatchObject({
      ok: true,
      batches: [
        {
          reference: utr,
          channel: 'card',
          gross: 3_000_000,
          fee: 54_000,
          feeGst: 9_720,
          net: 2_936_280,
          days: [{ date: day(), amount: 3_000_000 }],
          problems: [],
        },
      ],
    });
    const b = (
      preview as {
        batches: {
          channel: 'card';
          paidOn: string;
          reference: string;
          gross: number;
          fee: number;
          feeGst: number;
          days: { date: string; amount: number }[];
        }[];
      }
    ).batches[0]!;
    expect(await recordSettlements([{ ...b, source: 'file' }])).toMatchObject({
      ok: true,
      note: '1 settlement recorded',
    });
    expect(await balance(w, '1010')).toBe(0);
    expect(await balance(w, '1300')).toBe(9_720);
    // Read again, it is already recorded.
    expect(((await readSettlementFile(sf)) as { batches: { problems: string[] }[] }).batches[0]!.problems).toEqual([
      'Already recorded',
    ]);

    // Swiggy's annexure: two orders, ₹21,000. The agreed commission is 22%; one order was charged 30%.
    await as(w.people.owner);
    expect(await savePlatformTerms('swiggy', '22', plusDays(day(), -30), 'Contract')).toMatchObject({ ok: true });
    const swUtr = `SWG${w.outlet.slice(0, 6)}`;
    const pf = new FormData();
    pf.set('platform', 'swiggy');
    pf.set(
      'file',
      csv('swiggy.csv', [
        'Order ID,Order Date,Customer Payable,Commission,GST on Commission,TDS,TCS,GST deducted u/s 9(5),Net Payable,UTR,Payout Date',
        `SW-1,${dmy(day())},"12,000.00",2640.00,475.20,120.00,60.00,571.43,8133.37,${swUtr},${dmy(day())}`,
        `SW-2,${dmy(day())},"9,000.00",2700.00,486.00,90.00,45.00,428.57,5250.43,${swUtr},${dmy(day())}`,
      ]),
    );
    const pp = await readPayoutFile(pf);
    expect(pp.ok).toBe(true);
    const payout = (pp as Extract<typeof pp, { ok: true }>).payouts[0]!;
    expect(payout).toMatchObject({
      utr: swUtr,
      orders: 2_100_000,
      commission: 534_000,
      gstPaid: 100_000,
      net: 1_338_380,
      adjustments: 0,
      agreedBp: 2200,
      problems: [],
    });
    expect(payout.checks.days).toEqual([{ date: day(), sold: 2_100_000, paidBefore: 0, inPayout: 2_100_000, left: 0 }]);
    expect(payout.checks.findings.map((f) => f.text)).toEqual([
      'Commission came to 25.43% of the orders; the agreed rate is 22%',
      'Order SW-2: commission 30% against 22%',
    ]);
    expect(
      await recordPlatformPayout('swiggy', {
        ...payout,
        paidOn: payout.paidOn!,
        utr: payout.utr!,
        lines: payout.lines,
      }),
    ).toMatchObject({ ok: true });
    expect(await balance(w, '1110')).toBe(0);
    expect(await balance(w, '6750')).toBe(534_000);
    expect(await told(w, 'accountant', /Swiggy payout in/)).toBe(true);
    const view = await moneyInView(w.people.owner.id, w.outlet);
    expect(view.platforms.find((x) => x.platform === 'swiggy')).toMatchObject({ owed: 0, overpaid: [] });
    expect(view.platforms.find((x) => x.platform === 'zomato')).toMatchObject({ owed: 1_500_000, oldestUnpaid: day() });

    // The bank statement: both arrived. Each line is matched to its settlement or payout.
    expect(
      await pasteStatement(
        [`${day()},AXIS MERCHANT SETTLEMENT,29362.80,${utr}`, `${day()},SWIGGY PAYOUT,13383.80,${swUtr}`].join('\n'),
      ),
    ).toMatchObject({ ok: true });
    const candidates = await unmatchedMoneyIn(w.people.owner.id, w.outlet);
    expect(candidates.map((c) => [c.kind, c.net])).toEqual([
      ['settlement', 2_936_280],
      ['payout', 1_338_380],
    ]);
    const lines = (await bankView(w.people.owner.id, w.outlet)).lines;
    for (const c of candidates) {
      const line = lines.find((l) => l.amount_kobo === c.net)!;
      expect(await matchIncoming(line.id, c.kind, c.id)).toMatchObject({ ok: true });
    }
    const after = (await bankView(w.people.owner.id, w.outlet)).lines;
    expect(after.map((l) => [l.description, l.settlements?.reference ?? l.platform_payouts?.utr])).toEqual(
      expect.arrayContaining([
        ['AXIS MERCHANT SETTLEMENT', utr],
        ['SWIGGY PAYOUT', swUtr],
      ]),
    );
    expect(await unmatchedMoneyIn(w.people.owner.id, w.outlet)).toEqual([]);
  });

  it('a report replaced after the count keeps the cash total and says why; the owner hears of it', async () => {
    const w = world('Replace after count');
    await as(w.people.gm);
    const base: ReportInput = {
      source: 'typed',
      raw: '',
      gross: '10,000',
      discounts: '',
      cgst: '',
      sgst: '',
      vat: '',
      service: '',
      covers: '',
      bills: '',
      card: '6,000',
      cash: '4,000',
      upi: '',
      transfer: '',
      guestCredit: '',
      voids: [],
    };
    const send = (input: ReportInput) => {
      const fd = new FormData();
      fd.set('input', JSON.stringify(input));
      fd.set('date', day());
      return saveSalesReport(fd);
    };
    expect(await send(base)).toMatchObject({ ok: true });
    const expected = await rpc<number>('service', 'expected_cash', { p_outlet: w.outlet, p_date: day() });
    expect(await saveCount(day(), String(expected / 100))).toMatchObject({ ok: true });
    expect(await send({ ...base, card: '5,000', swiggy: '1,000' })).toEqual({
      ok: false,
      message: 'Say why the report is being replaced.',
    });
    expect(await send({ ...base, card: '5,000', cash: '5,000', replaceReason: 'Cash typed wrong' })).toEqual({
      ok: false,
      message:
        'The cash is already counted against ₹4,000 of cash sales: a corrected report must keep that cash total.',
    });
    expect(
      await send({ ...base, card: '5,000', swiggy: '1,000', replaceReason: 'A Swiggy order was rung up as card' }),
    ).toMatchObject({ ok: true });
    const s = await closeState(w.people.gm.id, w.outlet, day());
    expect(s.report).toMatchObject({
      card_kobo: 500_000,
      swiggy_kobo: 100_000,
      replace_reason: 'A Swiggy order was rung up as card',
    });
    expect(s.report!.replaces).not.toBeNull();
    expect(await told(w, 'owner', /Sales report replaced/)).toBe(true);
  });

  it('days with no report are listed, from the first report on', async () => {
    const w = world('Missing days');
    const first = plusDays(day(), -3);
    atClock(
      `${first} 22:00+05:30`,
      `select public.save_pos_report(${sqlText(w.outlet)}, ${sqlText(w.people.gm.id)}, ${sqlText(first)}, 'typed', null, null, null,
      '{"gross":0,"taxes":0,"transfer":0}', '[]');`,
    );
    expect(await daysWithoutReport(w.people.gm.id, w.outlet)).toEqual([plusDays(day(), -2), plusDays(day(), -1)]);
  });
});
