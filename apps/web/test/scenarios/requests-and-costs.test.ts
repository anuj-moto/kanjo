import { beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../support/setup';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { plain } from '../support/names';
import { psql } from '../support/stack';
import { plusDays, told, today, waitingFor } from '../support/views';
import { withoutClaude } from '../support/bills';
import { readCostLine, sendCost, sendRequest } from '@/app/(app)/record/actions';
import { decideRequest, markRequestDone } from '@/app/(app)/requests/actions';
import { judgeCost } from '@/app/(app)/costs/actions';
import { listRequests } from '@/server/requests';
import { listCosts } from '@/server/costs';
import { entries } from '@/server/books';

// Requests (things the team needs) and costs (money spent that isn't a supplier bill): the GM looks first, the owner
// decides what's big or what the GM asked for themselves, and an approved cost lands in the books under its head.
// Amounts are rupees.

let w: World;
beforeAll(() => { w = world('Requests and costs'); });

const request = (title: string, neededBy = today()) => sendRequest({ kind: 'operational', title, details: '', estimate: '25000', neededBy });
const made = async (p: ReturnType<typeof request>) => { const r = await p; if (!r.ok) throw new Error(r.message); return r; };
const statusOf = async (id: number) => (await listRequests(w.people.owner.id, w.outlet)).find((r) => r.id === id)?.status;
const cost = (line: string, what: string, amount: string, head: string, paidBy = 'bank', tillNote?: string) => sendCost({ line, what, amount, head, headSource: 'words', paidBy, tillNote });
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
    expect(await markRequestDone(r.id, 'Refilled this morning')).toEqual({ ok: true });
    expect(await statusOf(r.id)).toBe('done');
  });

  it('the GM passes a request up to the owner, who approves it', async () => {
    await as(w.people.receiver);
    const r = await made(request('New chest freezer'));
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
    expect(await request('Printer ink')).toEqual({ ok: false, message: 'Only people working at this outlet can ask for things.' });
    await as(w.people.chef);
    expect((await request('Napkins', plusDays(today(), -1))).ok).toBe(false);
  });
});

describe('Costs', () => {
  it("the GM records diesel: the owner is asked, and once they approve it's in the books under its head, paid from the bank", async () => {
    await as(w.people.gm);
    expect(await readCostLine('diesel 48000 bank')).toMatchObject({ what: 'Diesel', amount: '48,000', head: '6100', headSource: 'words', paidBy: 'bank', problem: null });
    // The amount comes back as the person would type it, paise included, so sending it as it stands is never refused.
    expect(await readCostLine('diesel 45.50 cash')).toMatchObject({ amount: '45.50', head: '6100', headSource: 'words', paidBy: 'cash' });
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

  it("the owner can put a cost under a different head as they approve it", async () => {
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
    expect(await cost('generator repair 400000 cash', 'Generator repair', '400000', '6300', 'cash')).toMatchObject({ ok: false, till: true, message: expect.stringMatching(/^The till should hold only ₹[\d,]+ before today's cash sales\./) });
    expect(await cost('generator repair 400000 cash', 'Generator repair', '400000', '6300', 'cash', 'Cash from the safe')).toMatchObject({ ok: true, status: 'posted' });
    expect((await costNamed('generator repair 400000 cash')).status).toBe('posted');
    expect(psql(`select till_note from public.costs where line = 'generator repair 400000 cash'`)).toBe('Cash from the safe');
  });

  it("the GM's cash cost beyond the till still goes to the owner, who is warned, and approving it needs the word", async () => {
    await as(w.people.gm);
    expect(await cost('fridge compressor 350000 cash', 'Fridge compressor', '350000', '6300', 'cash')).toMatchObject({ ok: true, status: 'proposed' });
    expect(await told(w, 'owner', new RegExp(`${plain(w.people.gm)}: Fridge compressor, ₹3,50,000 from the till, more than the till holds now`))).toBe(true);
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
    expect(await cost('auto rickshaw 300 cash', 'Auto rickshaw', '300', '6600', 'cash')).toEqual({ ok: false, message: 'Only the GM, the accountant or the owner records costs.' });
  });

  it("when the words don't settle the head, Claude suggests one; with Claude off, the person picks", async () => {
    claude.script('cost', { head: '6300' });
    await as(w.people.gm);
    expect(await readCostLine('compressor gas 30000 cash')).toMatchObject({ head: '6300', headSource: 'claude' });
    expect(await withoutClaude(() => readCostLine('compressor gas 30000 cash'))).toMatchObject({ head: null, headSource: null });
  });
});
