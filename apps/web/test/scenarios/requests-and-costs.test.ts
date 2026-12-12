import { beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../support/setup';
import { as } from '../support/next';
import { sqlText, world, type World } from '../support/world';
import { plain } from '../support/names';
import { psql } from '../support/stack';
import { plusDays, told, today, waitingFor } from '../support/views';
import { withoutClaude } from '../support/bills';
import { randomBytes } from 'node:crypto';
import { readCostLine, sendCost, sendRequest, sendSpend } from '@/app/(app)/record/actions';
import { decideRequest, markRequestDone } from '@/app/(app)/requests/actions';
import { judgeCost, payBack, sendCostOn } from '@/app/(app)/costs/actions';
import { listRequests } from '@/server/requests';
import { listCosts, mySpends, owedToStaff } from '@/server/costs';
import { entries } from '@/server/books';

// Requests (things the team needs) and costs (money spent that isn't a supplier bill): the GM looks first, the owner
// decides what's big (the major amount, ₹5,000) or what the GM asked for themselves, and an approved cost lands in the
// books under its head. Staff hand in what they spent with a photo; what they paid themselves is owed back to them until
// it's paid from the cash counter or the bank. A request marked done posts what it actually cost. Amounts are rupees.

let w: World;
beforeAll(() => {
  w = world('Requests and costs');
});

const request = (title: string, neededBy = today(), estimate = '2500') =>
  sendRequest({ kind: 'operational', title, details: '', estimate, neededBy });
/** A photo of a bill: bytes of its own, so no two are the same photo. */
const photo = () => new File([randomBytes(64)], 'bill.jpg', { type: 'image/jpeg' });
const form = (fields: Record<string, string | File | null>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null) fd.set(k, v);
  return fd;
};
const done = (id: number, fields: Record<string, string | File | null>) =>
  markRequestDone(form({ id: String(id), spent: 'yes', note: '', ...fields }));
const spend = (what: string, amount: string, head: string, paidBy = 'staff', p: File | null = photo(), note = '') =>
  sendSpend(form({ what, amount, head, paidBy, spentOn: today(), note, photo: p }));
const spendNamed = async (what: string) => (await listCosts(w.people.owner.id, w.outlet)).find((c) => c.what === what)!;
const linesOf = async (entryId: number | null) =>
  (await entries({ personId: w.people.owner.id }, w.outlet))
    .find((x) => x.id === entryId)!
    .journal_lines.map((l) => `${l.account_code}:${l.debit_kobo}:${l.credit_kobo}`)
    .join(',');
const made = async (p: ReturnType<typeof request>) => {
  const r = await p;
  if (!r.ok) throw new Error(r.message);
  return r;
};
const statusOf = async (id: number) =>
  (await listRequests(w.people.owner.id, w.outlet)).find((r) => r.id === id)?.status;
const cost = (line: string, what: string, amount: string, head: string, paidBy = 'bank', tillNote?: string) =>
  sendCost({ line, what, amount, head, headSource: 'words', paidBy, tillNote });
const costNamed = async (line: string) => (await listCosts(w.people.owner.id, w.outlet)).find((c) => c.line === line)!;

describe('Requests', () => {
  it("the chef's request waits for the GM, who approves it; the chef is told, and marks it done once it's sorted", async () => {
    await as(w.people.chef);
    const r = await made(request('Gas cylinder refill'));
    expect(r.status).toBe('submitted');
    expect((await waitingFor(w, 'gm')).requests.map((x) => x.id)).toContain(r.id);
    expect((await waitingFor(w, 'owner')).requests.map((x) => x.id)).not.toContain(r.id);
    await as(w.people.gm);
    expect(await decideRequest(r.id, 'approve', '')).toEqual({ ok: true });
    expect(await told(w, 'chef', /approved/i)).toBe(true);
    await as(w.people.chef);
    expect(await markRequestDone(form({ id: String(r.id), spent: 'no', note: 'Refilled this morning' }))).toEqual({
      ok: true,
    });
    expect(await statusOf(r.id)).toBe('done');
  });

  it('the GM passes a request up to the owner, who approves it', async () => {
    await as(w.people.receiver);
    const r = await made(request('New chest freezer', today(), '45000'));
    await as(w.people.gm);
    expect(await decideRequest(r.id, 'escalate', 'Big spend')).toEqual({ ok: true });
    expect((await waitingFor(w, 'owner')).requests.map((x) => x.id)).toContain(r.id);
    await as(w.people.owner);
    expect(await decideRequest(r.id, 'approve', '')).toEqual({ ok: true });
    expect(await statusOf(r.id)).toBe('approved');
  });

  it("the GM's own request goes to the owner; the owner's own is approved at once", async () => {
    await as(w.people.gm);
    expect((await made(request('Repaint the bar'))).status).toBe('escalated');
    await as(w.people.owner);
    expect((await made(request('New menu boards'))).status).toBe('approved');
  });

  it('turning a request down needs a reason', async () => {
    await as(w.people.chef);
    const r = await made(request('Second blender'));
    await as(w.people.gm);
    expect((await decideRequest(r.id, 'reject', '')).ok).toBe(false);
    expect(await decideRequest(r.id, 'reject', 'We have two already')).toEqual({ ok: true });
    expect(await statusOf(r.id)).toBe('rejected');
  });

  it("the accountant doesn't raise requests, and nothing can be needed by a day already past", async () => {
    await as(w.people.accountant);
    expect(await request('Printer ink')).toEqual({
      ok: false,
      message: 'Only people working at this outlet can ask for things.',
    });
    await as(w.people.chef);
    expect((await request('Napkins', plusDays(today(), -1))).ok).toBe(false);
  });
});

describe('Costs', () => {
  it("the GM records diesel: the owner is asked, and once they approve it's in the books under its head, paid from the bank", async () => {
    await as(w.people.gm);
    expect(await readCostLine('diesel 48000 bank')).toMatchObject({
      what: 'Diesel',
      amount: '48,000',
      head: '6100',
      headSource: 'words',
      paidBy: 'bank',
      problem: null,
    });
    // The amount comes back as the person would type it, paise included, so sending it as it stands is never refused.
    expect(await readCostLine('diesel 45.50 cash')).toMatchObject({
      amount: '45.50',
      head: '6100',
      headSource: 'words',
      paidBy: 'cash',
    });
    expect(await cost('diesel 48000 bank', 'Diesel', '48000', '6100')).toMatchObject({ ok: true, status: 'proposed' });
    const c = await costNamed('diesel 48000 bank');
    expect((await waitingFor(w, 'owner')).costs.map((x) => x.id)).toContain(c.id);
    expect(await told(w, 'owner', /cost/i)).toBe(true);
    await as(w.people.owner);
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: true });
    const posted = await costNamed('diesel 48000 bank');
    expect(posted.status).toBe('posted');
    const e = (await entries({ personId: w.people.accountant.id }, w.outlet)).find((x) => x.id === posted.entry_id)!;
    expect(e.journal_lines.find((l) => l.account_code === '6100')?.debit_kobo).toBe(4_800_000);
    expect(e.journal_lines.find((l) => l.account_code === '1020')?.credit_kobo).toBe(4_800_000);
  });

  it('the owner can put a cost under a different head as they approve it', async () => {
    await as(w.people.gm);
    await cost('compressor service 30000 cash', 'Compressor service', '30000', '6800', 'cash');
    const c = await costNamed('compressor service 30000 cash');
    await as(w.people.owner);
    expect(await judgeCost(c.id, true, '', '6300')).toMatchObject({ ok: true });
    const approved = await costNamed('compressor service 30000 cash');
    const e = (await entries({ personId: w.people.owner.id }, w.outlet)).find((x) => x.id === approved.entry_id)!;
    expect(e.journal_lines.find((l) => l.account_code === '6300')?.debit_kobo).toBe(3_000_000);
    expect(e.journal_lines.find((l) => l.account_code === '1000')?.credit_kobo).toBe(3_000_000);
  });

  it("the owner's own cost posts at once", async () => {
    await as(w.people.owner);
    expect(await cost('rent 2500000 bank', 'Rent', '2500000', '6400')).toMatchObject({ ok: true, status: 'posted' });
  });

  it("the owner's own cash cost beyond the till needs a word on where the cash came from", async () => {
    await as(w.people.owner);
    expect(await cost('generator repair 400000 cash', 'Generator repair', '400000', '6300', 'cash')).toMatchObject({
      ok: false,
      till: true,
      message: expect.stringMatching(/^The cash counter should hold only ₹[\d,]+ before today's cash sales\./),
    });
    expect(
      await cost('generator repair 400000 cash', 'Generator repair', '400000', '6300', 'cash', 'Cash from the safe'),
    ).toMatchObject({ ok: true, status: 'posted' });
    expect((await costNamed('generator repair 400000 cash')).status).toBe('posted');
    expect(psql(`select till_note from public.costs where line = 'generator repair 400000 cash'`)).toBe(
      'Cash from the safe',
    );
  });

  it("the GM's cash cost beyond the till still goes to the owner, who is warned, and approving it needs the word", async () => {
    await as(w.people.gm);
    expect(await cost('fridge compressor 350000 cash', 'Fridge compressor', '350000', '6300', 'cash')).toMatchObject({
      ok: true,
      status: 'proposed',
    });
    expect(
      await told(
        w,
        'owner',
        new RegExp(
          `${plain(w.people.gm)}: Fridge compressor, ₹3,50,000 from the cash counter, more than the cash counter holds now`,
        ),
      ),
    ).toBe(true);
    const c = await costNamed('fridge compressor 350000 cash');
    await as(w.people.owner);
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: false, till: true });
    expect(await judgeCost(c.id, true, "From today's takings", null)).toMatchObject({ ok: true });
    expect(psql(`select till_note from public.costs where id = ${c.id}`)).toBe("From today's takings");
  });

  it('turning a cost down needs a reason, and the GM is told', async () => {
    await as(w.people.gm);
    await cost('instagram ads 15000 bank', 'Instagram ads', '15000', '6500');
    const c = await costNamed('instagram ads 15000 bank');
    await as(w.people.owner);
    expect((await judgeCost(c.id, false, '', null)).ok).toBe(false);
    expect(await judgeCost(c.id, false, 'Not this month', null)).toMatchObject({ ok: true });
    expect(await told(w, 'gm', /cost/i)).toBe(true);
  });

  it("only the owner approves costs, and the receiver can't record them", async () => {
    await as(w.people.gm);
    await cost('cleaning 8000 cash', 'Cleaning', '8000', '6800', 'cash');
    const c = await costNamed('cleaning 8000 cash');
    expect(await judgeCost(c.id, true, '', null)).toEqual({ ok: false, message: 'Only the owner approves costs.' });
    await as(w.people.receiver);
    expect(await cost('auto rickshaw 300 cash', 'Auto rickshaw', '300', '6600', 'cash')).toEqual({
      ok: false,
      message: 'Only the GM, the accountant or the owner records costs.',
    });
  });

  it("when the words don't settle the head, Claude suggests one; with Claude off, the person picks", async () => {
    claude.script('cost', { head: '6300' });
    await as(w.people.gm);
    expect(await readCostLine('compressor gas 30000 cash')).toMatchObject({ head: '6300', headSource: 'claude' });
    expect(await withoutClaude(() => readCostLine('compressor gas 30000 cash'))).toMatchObject({
      head: null,
      headSource: null,
    });
  });
});

describe('Money out', () => {
  it('at the major amount or more the GM only sends a request on, with a note', async () => {
    await as(w.people.chef);
    const r = await made(request('Walk-in cooler door', today(), '8000'));
    await as(w.people.gm);
    expect(await decideRequest(r.id, 'approve', '')).toEqual({
      ok: false,
      message: 'At ₹5,000 or more the owner decides: send it on with a note.',
    });
    expect(await decideRequest(r.id, 'escalate', '')).toEqual({
      ok: false,
      message: 'Say in a note why it should go ahead.',
    });
    expect(await decideRequest(r.id, 'escalate', 'Door seal is gone')).toEqual({ ok: true });
    expect((await waitingFor(w, 'owner')).requests.map((x) => x.id)).toContain(r.id);
  });

  it('a request marked done within its estimate posts what it cost, owed to whoever paid; the GM pays them back from the till', async () => {
    await as(w.people.chef);
    const r = await made(request('Gas refill for the tandoor'));
    await as(w.people.gm);
    await decideRequest(r.id, 'approve', '');
    await as(w.people.chef);
    expect((await done(r.id, { actual: '2400', paidBy: 'staff', head: '6100', photo: null })).ok).toBe(false); // no photo of the bill
    expect(await done(r.id, { actual: '2400', paidBy: 'staff', head: '6100', photo: photo() })).toMatchObject({
      ok: true,
      status: 'posted',
    });
    expect(await statusOf(r.id)).toBe('done');
    const c = (await listCosts(w.people.owner.id, w.outlet)).find((x) => x.request_id === r.id)!;
    expect(c).toMatchObject({ source: 'request', paid_by: 'staff', owed_to: w.people.chef.id, status: 'posted' });
    expect(await linesOf(c.entry_id)).toBe('6100:240000:0,2210:0:240000');
    expect((await mySpends(w.people.chef.id, w.outlet)).map((x) => x.id)).toContain(c.id);
    await as(w.people.gm);
    expect(await payBack(c.id, 'bank')).toEqual({ ok: false, message: 'Only the owner pays back from the bank.' });
    // The costs above took the cash counter below nothing; cash drawn from the bank fills it (an empty till leaves it owed: 34_money_out.sql).
    psql(`select public.post_entry(${sqlText(w.outlet)}, public.business_date_for(now()), 'adjustment', 'Cash drawn for the till', ${sqlText(`float:${w.outlet}`)},
      '[{"account":"1000","debit":100000000},{"account":"1020","credit":100000000}]', 'posting-1.1', ${sqlText(w.people.owner.id)})`);
    expect(await payBack(c.id, 'cash')).toEqual({ ok: true });
    expect(psql(`select count(*) from public.staff_repayments where cost_id = ${c.id}`)).toBe('1');
    expect(await told(w, 'chef', /Paid back/)).toBe(true);
  });

  it('more than 20% over its estimate, a request cost waits for the owner before it posts', async () => {
    await as(w.people.chef);
    const r = await made(request('Plumber for the sink'));
    await as(w.people.gm);
    await decideRequest(r.id, 'approve', '');
    expect(
      await done(r.id, { actual: '3500', paidBy: 'accrued', head: '6300', note: 'Pipe had to be replaced' }),
    ).toMatchObject({ ok: true, status: 'proposed', waitsFor: 'owner' });
    const c = (await listCosts(w.people.owner.id, w.outlet)).find((x) => x.request_id === r.id)!;
    expect((await waitingFor(w, 'owner')).costs.map((x) => x.id)).toContain(c.id);
    expect((await waitingFor(w, 'gm')).costs.map((x) => x.id)).not.toContain(c.id);
    await as(w.people.owner);
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: true });
    expect(await linesOf((await spendNamed('Plumber for the sink')).entry_id)).toBe('6300:350000:0,2200:0:350000');
  });

  it('the receiver hands in what they spent; the GM approves it into the books, owed to them, and the same photo twice is refused', async () => {
    await as(w.people.receiver);
    const p = photo();
    expect(await spend('Cleaning cloths', '640', '6800', 'staff', null)).toEqual({
      ok: false,
      message: 'Add a photo of the bill.',
    });
    expect(await spend('Cleaning cloths', '640', '6800', 'staff', p)).toMatchObject({ ok: true, status: 'proposed' });
    expect(
      await spend(
        'Kitchen cloths',
        '320',
        '6800',
        'staff',
        new File([await p.arrayBuffer()], 'again.jpg', { type: 'image/jpeg' }),
      ),
    ).toEqual({ ok: false, message: 'This photo is already attached to another record.' });
    expect((await spend('Cleaning cloths', '640', '6800')).ok).toBe(false); // the same amount, same day, no word of why
    const c = await spendNamed('Cleaning cloths');
    expect((await waitingFor(w, 'gm')).costs.map((x) => x.id)).toContain(c.id);
    expect((await waitingFor(w, 'owner')).costs.map((x) => x.id)).not.toContain(c.id);
    expect(await told(w, 'gm', /Spend to approve/)).toBe(true);
    await as(w.people.gm);
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: true });
    expect(await linesOf((await spendNamed('Cleaning cloths')).entry_id)).toBe('6800:64000:0,2210:0:64000');
    expect(await told(w, 'receiver', /owed to you/)).toBe(true);
    expect((await owedToStaff(w.outlet)).find((o) => o.person_id === w.people.receiver.id)?.owed_kobo).toBe(64_000);
  });

  it('a spend at the major amount: the GM sends it on, the owner approves and pays it back by bank', async () => {
    await as(w.people.chef);
    expect(await spend('Water pump repair', '6200', '6300')).toMatchObject({ ok: true, status: 'proposed' });
    const c = await spendNamed('Water pump repair');
    await as(w.people.gm);
    expect(await judgeCost(c.id, true, '', null)).toEqual({
      ok: false,
      message: 'At ₹5,000 or more the owner decides: send it on with a note.',
    });
    expect(await sendCostOn(c.id, 'Pump failed on Sunday')).toEqual({ ok: true });
    expect((await waitingFor(w, 'owner')).costs.map((x) => x.id)).toContain(c.id);
    await as(w.people.owner);
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: true });
    expect(await payBack(c.id, 'bank')).toEqual({ ok: true });
    expect(psql(`select paid_from from public.staff_repayments where cost_id = ${c.id}`)).toBe('bank');
  });

  it('a spend from the till posts against the till, and a refused one posts nothing', async () => {
    await as(w.people.receiver);
    await spend('Auto to the market', '180', '6600', 'cash');
    await spend('Snacks for the team', '450', '6800', 'cash');
    const auto = await spendNamed('Auto to the market'),
      snacks = await spendNamed('Snacks for the team');
    await as(w.people.gm);
    await judgeCost(auto.id, true, '', null);
    expect(await linesOf((await spendNamed('Auto to the market')).entry_id)).toBe('6600:18000:0,1000:0:18000');
    expect(await judgeCost(snacks.id, false, 'Not a business cost', null)).toMatchObject({ ok: true });
    expect((await spendNamed('Snacks for the team')).entry_id).toBeNull();
  });
});

describe('An outlet without a GM', () => {
  let solo: World;
  beforeAll(() => {
    solo = world('Owner-run outlet', { withoutGm: true });
  });

  it('what would wait for the GM waits for the owner, who is told', async () => {
    await as(solo.people.chef);
    const r = await sendRequest({
      kind: 'operational',
      title: 'Mop heads',
      details: '',
      estimate: '600',
      neededBy: today(),
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.status).toBe('submitted');
    expect((await waitingFor(solo, 'owner')).requests.map((x) => x.id)).toContain(r.id);
    expect(await told(solo, 'owner', /New request to decide/)).toBe(true);
    expect(
      await sendSpend(
        form({
          what: 'Floor cleaner',
          amount: '350',
          head: '6800',
          paidBy: 'staff',
          spentOn: today(),
          note: '',
          photo: photo(),
        }),
      ),
    ).toMatchObject({ ok: true });
    const c = (await listCosts(solo.people.owner.id, solo.outlet)).find((x) => x.what === 'Floor cleaner')!;
    expect((await waitingFor(solo, 'owner')).costs.map((x) => x.id)).toContain(c.id);
    expect(await told(solo, 'owner', /Spend to approve/)).toBe(true);
    await as(solo.people.owner);
    expect(await decideRequest(r.id, 'approve', '')).toEqual({ ok: true });
    expect(await judgeCost(c.id, true, '', null)).toMatchObject({ ok: true });
  });
});
