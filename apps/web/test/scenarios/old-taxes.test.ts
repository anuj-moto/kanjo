import { describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { atClock, sqlText, world } from '../support/world';
import { plusDays, today } from '../support/views';
import { readerOffInThisFile } from '../support/bills';
import { proposeOldTaxSplit } from '@/app/(app)/reconcile/actions';
import { decide } from '@/app/(app)/adjustments/actions';
import { trialBalance } from '@/server/books';
import { legacyTaxDraft } from '@/server/tax-split';
import { select } from '@/server/db';

// The days closed before the tax split stay as they closed; what they left in the old tax account (2300) moves once.
// The server drafts each day it can (the stored report text, read again by today's parser, adding up exactly to what
// the day posted); the accountant types the rest, proposes, and the owner approves one adjustment. The old account
// ends at zero, each head holds its part, and each day's split is kept for the returns.

readerOffInThisFile();

describe('The taxes posted before the split', () => {
  it('drafted where the report can be read again, typed where not, proposed by the accountant, approved by the owner', async () => {
    const w = world('Old taxes');
    const pasted = plusDays(today(), -4),
      typed = plusDays(today(), -3);
    const o = sqlText(w.outlet),
      gm = sqlText(w.people.gm.id);
    // Two days closed the old way: every tax (and the service charge) in 2300. One kept its pasted report, whose CGST,
    // SGST and service charge lines add up to what it posted; the other was typed, with nothing to read again.
    for (const [date, tax, gross] of [
      [pasted, 1_250_000, 21_250_000],
      [typed, 400_000, 8_400_000],
    ] as const) {
      atClock(
        `${date} 23:30+05:30`,
        `select public.post_entry(${o}, ${sqlText(date)}, 'sales', 'Sales, ${date}', ${sqlText(`sales:${w.outlet}:${date}`)},
        '[{"account":"1000","debit":${gross}},{"account":"4000","credit":${gross - tax}},{"account":"2300","credit":${tax}}]', 'posting-1.0', ${gm});`,
      );
    }
    atClock(
      `${pasted} 23:00+05:30`,
      `
      with r as (insert into public.pos_reports (outlet_id, business_date, source, raw_text, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
                   card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, gross_read)
        values (${o}, ${sqlText(pasted)}, 'paste', 'Gross sales 2,12,500.00\nCGST 5,000.00\nSGST 5,000.00\nService charge 2,500.00\nCash 2,12,500.00',
                'pos-generic@3', 21250000, 0, 1250000, 0, 21250000, 0, 0, ${gm}, 'with_tax') returning id)
      select set_config('kanjo.writer', 'fn', false);
      insert into public.day_closes (outlet_id, business_date, report_id, banked_kobo, closed_by, closed_at, clean)
        select ${o}, ${sqlText(pasted)}, id, 0, ${gm}, now(), true from public.pos_reports where outlet_id = ${o} and business_date = ${sqlText(pasted)};`,
    );

    const draft = await legacyTaxDraft(w.outlet, false);
    expect(draft.held).toBe(1_650_000);
    expect(draft.days).toEqual([
      {
        date: pasted,
        moved: 1_250_000,
        split: { cgst: 500_000, sgst: 500_000, vat: 0, service: 250_000, source: 'reread' },
        why: null,
      },
      { date: typed, moved: 400_000, split: null, why: 'No report is kept for this day.' },
    ]);

    // Only the accountant or the owner; the typed day must add up to what it posted.
    await as(w.people.gm);
    expect(await proposeOldTaxSplit([])).toEqual({
      ok: false,
      message: 'Only the accountant or the owner reconciles.',
    });
    await as(w.people.accountant);
    expect(
      await proposeOldTaxSplit([{ date: typed, cgst: '2,000', sgst: '1,000', vat: '', service: '' }]),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/must add up to the ₹4,000 it put in the old tax account/),
    });
    expect(
      await proposeOldTaxSplit([{ date: typed, cgst: '2,000', sgst: '2,000', vat: '', service: '' }]),
    ).toMatchObject({ ok: true });
    expect(await legacyTaxDraft(w.outlet, false)).toMatchObject({ proposed: 1_650_000, days: [] });

    // The owner approves the one adjustment; the old account is empty and the heads hold it.
    const [adj] = await select<{ id: number; status: string }>(
      'service',
      `adjustment_requests?select=id,status&outlet_id=eq.${w.outlet}&status=eq.proposed`,
    );
    await as(w.people.owner);
    expect(await decide(adj!.id, true, '')).toMatchObject({ ok: true });
    const tb = await trialBalance({ personId: w.people.accountant.id }, w.outlet);
    const credit = (code: string) => {
      const r = tb.find((x) => x.account_code === code);
      return (r?.credit_kobo ?? 0) - (r?.debit_kobo ?? 0);
    };
    expect({ old: credit('2300'), cgst: credit('2310'), sgst: credit('2320'), service: credit('4100') }).toEqual({
      old: 0,
      cgst: 700_000,
      sgst: 700_000,
      service: 250_000,
    });
    const kept = await select<{ business_date: string; source: string }>(
      'service',
      `legacy_tax_splits?select=business_date,source&outlet_id=eq.${w.outlet}&order=business_date`,
    );
    expect(kept).toEqual([
      { business_date: pasted, source: 'reread' },
      { business_date: typed, source: 'typed' },
    ]);
    expect(await legacyTaxDraft(w.outlet, false)).toMatchObject({ held: 0, proposed: 0, days: [] });
  });
});
