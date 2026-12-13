import { beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../support/setup';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { plain } from '../support/names';
import { today } from '../support/views';
import { withoutClaude } from '../support/bills';
import { placeOrders } from '@/app/(app)/orders/actions';
import { proposeSupplier } from '@/app/(app)/suppliers/actions';
import { POST as ask } from '@/app/(app)/ask/route';
import { select } from '@/server/db';

// Ask Kanjō: the owner asks about their books in plain words. Claude (here, the fake on localhost) calls read-only tools
// that look things up as the owner at their own outlets, and the answer streams back. Only the owner, only inside the
// app, only about outlets they own, and every question is noted.

let w: World, other: World;
beforeAll(async () => {
  w = world('Ask');
  other = world('Another business');
  // Waiting on the owner: the GM's own order and a supplier the GM added.
  await as(w.people.gm);
  await placeOrders({
    forDate: today(),
    requestId: null,
    note: '',
    groups: [{ supplierId: w.suppliers.drinks, items: [{ item: 'Soda (crate)', qty: '4' }] }],
  });
  await proposeSupplier({
    name: `Powai Ice ${w.outlet.slice(0, 4)}`,
    phone: '',
    contact: '',
    supplies: 'Ice',
    terms: '0',
  });
});

const question = (q: string, headers: Record<string, string> = {}) =>
  new Request('http://localhost:3000/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'localhost:3000', ...headers },
    body: JSON.stringify({ question: q, history: [] }),
  });
async function events(res: Response) {
  return (await res.text())
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type: string; text?: string; message?: string });
}
const answer = (es: { type: string; text?: string }[]) =>
  es
    .filter((e) => e.type === 'text')
    .map((e) => e.text)
    .join('');

describe('Ask Kanjō', () => {
  it("the owner asks what's waiting: it is looked up in this outlet's books and the answer streams back with what was found", async () => {
    const before = claude.seen.length;
    await as(w.people.owner);
    const res = await ask(question('Anything waiting for me?'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const es = await events(res);
    expect(es.at(-1)?.type).toBe('done');
    expect(es.some((e) => e.type === 'status')).toBe(true); // "Checking what's waiting for you" while the tool runs
    const said = answer(es);
    expect(said).toMatch(/^Here is what the books say:/);
    // What waits for the owner, under the owner's own headings, with the GM named without their role.
    expect(said).toContain(`Powai Ice ${w.outlet.slice(0, 4)}`);
    expect(said).toContain('"orders_waiting_for_the_owner"');
    expect(said).toMatch(new RegExp(`"asked_by":\\s*"${plain(w.people.gm)}"`));
    // Two rounds with Claude: the question, then the tool's result. Only read-only tools were offered.
    const calls = claude.seen.slice(before);
    expect(calls).toHaveLength(2);
    expect((calls[0]!.body.tools as { name: string }[]).map((t) => t.name).sort()).toEqual([
      'business_summary',
      'day_at_outlet',
      'find_transactions',
      'money_owed',
      'team_activity',
      'whats_waiting',
    ]);
    // The prompt speaks of India time and names the business and its owner.
    const system = JSON.stringify(calls[0]!.body.system);
    expect(system).toContain('India time (IST)');
    expect(system).toContain(`${plain(w.people.owner)}, owner of ${w.name}`);
    // No phone numbers or PINs ever go to Claude.
    const sent = JSON.stringify(calls.map((c) => c.body));
    for (const p of Object.values(w.people)) {
      expect(sent).not.toContain(p.phone);
      expect(sent).not.toContain(p.pin);
    }
  });

  it('every question is noted in the activity log, with the prompt version it was asked under', async () => {
    const asked = await select<{ detail: { question: string; prompt: string } }>(
      'service',
      `audit_log?select=detail&actor=eq.${w.people.owner.id}&action=eq.ask`,
    );
    expect(asked.find((a) => a.detail.question === 'Anything waiting for me?')?.detail.prompt).toBe('ask-2');
  });

  it("asked about an outlet of another business, nothing is read from it: the tool says which outlets are the owner's", async () => {
    claude.script('ask', { tool: { name: 'whats_waiting', input: { outlet: other.name } } });
    await as(w.people.owner);
    const es = await events(await ask(question(`What's waiting at ${other.name}?`)));
    const said = answer(es);
    expect(said).not.toContain(other.supplierNames.veg);
    expect(said).toContain(`No outlet called "${other.name}". Your outlets: ${w.name}.`);
  });

  it('only the owner, as themselves, and only from inside the app', async () => {
    await as(w.people.gm);
    const gm = await ask(question('Hi'));
    expect(gm.status).toBe(403);
    expect(await gm.json()).toEqual({ message: 'Ask Kanjō is for the owner.' });
    await as(w.people.owner, { viewAs: w.people.gm });
    expect((await ask(question('Hi'))).status).toBe(403);
    await as(w.people.owner);
    const outside = await ask(question('Hi', { origin: 'https://evil.example' }));
    expect(outside.status).toBe(403);
    expect(await outside.json()).toEqual({ message: 'Ask Kanjō answers only inside Kanjō.' });
  });

  it("without a Claude key Ask Kanjō says it isn't switched on", async () => {
    await as(w.people.owner);
    const res = await withoutClaude(() => ask(question('Hi')));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      message: 'Ask Kanjō isn’t switched on yet: the Claude key isn’t set on the server.',
    });
  });

  it('when Claude is busy, the owner is told to try again rather than given a half answer', async () => {
    claude.fail('ask', 529, 3);
    await as(w.people.owner);
    const es = await events(await ask(question('How was today?')));
    expect(es.at(-1)).toMatchObject({ type: 'error' });
  });
});
