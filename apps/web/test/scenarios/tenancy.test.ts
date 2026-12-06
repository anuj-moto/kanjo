import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { makePin } from '@ki/core';
import { as, cookieJar, redirectOf, signedOut } from '../support/next';
import { slackPosts } from '../support/setup';
import { psql } from '../support/stack';
import { sqlText, world, type World } from '../support/world';
import { plain } from '../support/names';
import { plusDays, told, today } from '../support/views';
import { addOutletAction, saveOutletAction, signIn, switchOutlet, viewAs } from '@/app/actions';
import { changeDuties, editAccount, endAccess, giveAccess, newPerson, restoreAccess, setPinFor, signOutAll } from '@/app/(app)/people/actions';
import { proposeLimits, signLimits } from '@/app/(app)/limits/actions';
import { placeOrders } from '@/app/(app)/orders/actions';
import { POST as inboundPos } from '@/app/api/inbound/pos/route';
import { accountDetail, peopleAt } from '@/server/people';
import { activePolicy, listPolicies } from '@/server/policy';
import { emailedReport } from '@/server/pos-email';
import { getViewer, mayViewAs } from '@/server/session';
import { morning } from '@/server/slack';
import { select } from '@/server/db';

// Two businesses side by side. A has Slack and the emailed POS report switched on; B has both off. Nothing of one ever
// reaches the other: an owner of A can't view the app as B's people, read their accounts or change them; a phone
// number or email someone in B has is refused without naming them; outlet names and POS names may repeat across
// businesses; Slack carries only A's alerts and A's 7:00 messages; an emailed report reaches only a business that
// takes reports by email; each business keeps its own limits; and B's people read nothing of A's through the
// database's own rules.

// The Slack outbox is shared by every scenario file on the test stack. In this file it is never claimed, so the 7:00
// job's last step (sending what's still queued) finds nothing, and alerts other files queue stay for them to send.
vi.mock('@/server/db', async (importOriginal) => {
  const db = await importOriginal<typeof import('@/server/db')>();
  const rpc = (async (who: Parameters<typeof db.rpc>[0], fn: string, args: Record<string, unknown>) =>
    fn === 'claim_slack_outbox' ? [] : db.rpc(who, fn, args)) as typeof db.rpc;
  return { ...db, rpc };
});

let a: World;
let b: World;
beforeAll(() => {
  a = world('Tenancy A');
  b = world('Tenancy B');
  // Only this file's own business B is changed.
  psql(`update public.businesses set slack_enabled = false, pos_email_enabled = false where id = ${sqlText(b.business)};`);
});

const form = (entries: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(entries)) f.set(k, v); return f; };
/** What the database says when an owner reaches for a person of another business (straight apostrophe, as it writes it). */
const NOT_OURS = "That person isn't part of this business.";
const env = process.env as Record<string, string>;
/** The POS report emailed to the app, as Postmark posts it; the app's answer. */
const emailReport = async (subject: string, lines: string[]) => {
  const auth = `Basic ${Buffer.from(`${env.POSTMARK_INBOUND_USER}:${env.POSTMARK_INBOUND_PASSWORD}`).toString('base64')}`;
  const res = await inboundPos(new Request('http://localhost:3000/api/inbound/pos', { method: 'POST', headers: { authorization: auth },
    body: JSON.stringify({ From: 'reports@pos.test', Subject: subject, TextBody: lines.join('\n') }) }));
  return res.text();
};

describe("An owner reaches only their own business's people", () => {
  it("A's owner can view the app as A's GM but not as B's: refused, no cookie, nothing logged; a forged cookie changes nothing", async () => {
    await as(a.people.owner);
    const v = (await getViewer())!;
    expect(await mayViewAs(v, a.people.gm.id)).toBe(true);
    expect(await mayViewAs(v, b.people.gm.id)).toBe(false);
    expect(await mayViewAs(v, b.people.owner.id)).toBe(false);

    expect(await redirectOf(() => viewAs(form({ personId: b.people.gm.id })))).toBe('/');
    expect(cookieJar().has('ki_view_as')).toBe(false);
    expect(await select('service', `audit_log?select=id&action=eq.view_as&actor=eq.${a.people.owner.id}&detail->>target=eq.${b.people.gm.id}`)).toEqual([]);
    // Their own GM, yes (and that is logged).
    expect(await redirectOf(() => viewAs(form({ personId: a.people.gm.id })))).toBe('/');
    expect(cookieJar().has('ki_view_as')).toBe(true);
    expect(await select('service', `audit_log?select=id&action=eq.view_as&actor=eq.${a.people.owner.id}&detail->>target=eq.${a.people.gm.id}`)).toHaveLength(1);

    // A view-as cookie for B's GM, signed exactly as the app signs one, is ignored: the owner sees their own view.
    await as(a.people.owner, { viewAs: b.people.gm });
    const forged = (await getViewer())!;
    expect(forged).toMatchObject({ person: { id: a.people.owner.id }, readOnly: false, outlet: { id: a.outlet }, roles: ['owner'] });
    expect(forged.outlets.every((o) => o.businessId === a.business)).toBe(true);
  });

  it("the account page of B's person shows A's owner nothing: its lookup comes back empty, while A's own GM shows", async () => {
    // app/(app)/people/[id]/page.tsx answers "not found" when accountDetail is null.
    expect(await accountDetail(b.people.gm.id, a.people.owner.id)).toBeNull();
    expect(await accountDetail(b.people.owner.id, a.people.owner.id)).toBeNull();
    expect(await accountDetail(a.people.gm.id, b.people.owner.id)).toBeNull();
    expect(await accountDetail(a.people.gm.id, a.people.owner.id)).toMatchObject({
      account: { id: a.people.gm.id }, places: [expect.objectContaining({ outlet_id: a.outlet, role: 'gm' })],
    });
  });

  it("A's owner can't change anything of B's people: details, access, duties, PIN, sessions, switching off or on; B's GM works on as before", async () => {
    await as(b.people.gm);
    const session = cookieJar().get('ki_session')!;
    await as(a.people.owner);
    expect(await editAccount(b.people.gm.id, 'Someone else', '', '', '')).toEqual({ ok: false, message: NOT_OURS });
    expect(await giveAccess(b.people.gm.id, a.outlet, 'gm', [], true)).toEqual({ ok: false, message: NOT_OURS });
    expect(await changeDuties(b.people.chef.id, ['receiving'])).toEqual({ ok: false, message: NOT_OURS });
    expect(await setPinFor(b.people.gm.id, makePin())).toEqual({ ok: false, message: NOT_OURS });
    expect(await signOutAll(b.people.gm.id)).toEqual({ ok: false, message: NOT_OURS });
    expect(await restoreAccess(b.people.gm.id, 'Back from leave')).toEqual({ ok: false, message: NOT_OURS });
    expect(await endAccess(b.people.gm.id, 'Leaving us')).toEqual({ ok: false, message: 'This person has no access here to end.' });
    expect(await select('service', `audit_log?select=action&actor=eq.${a.people.owner.id}&detail->>person=eq.${b.people.gm.id}`)).toEqual([]);

    // B's GM: the same name, PIN and session, and still the GM at B; B's chef keeps the ordering duty.
    const [gm] = await select<{ display_name: string; pin_temporary: boolean }>('service', `people?select=display_name,pin_temporary&id=eq.${b.people.gm.id}`);
    expect(gm).toEqual({ display_name: b.people.gm.name, pin_temporary: false });
    expect((await peopleAt(b.outlet)).find((p) => p.person_id === b.people.chef.id)?.duties).toEqual(['ordering']);
    signedOut();
    cookieJar().set('ki_session', session);
    expect(await getViewer()).toMatchObject({ person: { id: b.people.gm.id }, roles: ['gm'], outlet: { id: b.outlet } });
    expect(await redirectOf(() => signIn(null, form({ phone: b.people.gm.phone.slice(3), pin: b.people.gm.pin, country: 'IN' })))).toBe('/');
  });

  it("a phone number or email someone in B has is refused for a new person at A without naming them or B; inside A the clash names the colleague", async () => {
    // B's owner gives B's GM an email (keeping her phone number).
    const email = `kavita.${b.outlet.slice(0, 6)}@tenancy.test`;
    await as(b.people.owner, { outlet: b.outlet });
    expect(await editAccount(b.people.gm.id, b.people.gm.name, email, b.people.gm.phone, '')).toEqual({ ok: true });

    await as(a.people.owner);
    const byPhone = await newPerson('Deepak Joshi', 'staff', ['receiving'], '', b.people.gm.phone.slice(3), 'IN');
    expect(byPhone).toEqual({ ok: false, message: "That phone number can't be used for a new account. Check it or use another." });
    const byEmail = await newPerson('Deepak Joshi', 'staff', ['receiving'], email.toUpperCase(), '', 'IN');
    expect(byEmail).toEqual({ ok: false, message: "That email can't be used for a new account. Check it or use another." });
    for (const r of [byPhone, byEmail]) {
      expect(JSON.stringify(r)).not.toContain(plain(b.people.gm));
      expect(JSON.stringify(r)).not.toContain(b.name);
    }
    // Someone in A with that number: named (without the role in brackets).
    expect(await newPerson('Deepak Joshi', 'staff', ['receiving'], '', a.people.chef.phone.slice(3), 'IN'))
      .toEqual({ ok: false, message: `${plain(a.people.chef)} already uses that phone number.` });
    expect((await peopleAt(a.outlet)).some((p) => p.people?.display_name === 'Deepak Joshi')).toBe(false);
  });
});

describe('Outlets', () => {
  it("B's owner may name an outlet exactly as A's is; each owner sees only their own, and A's owner can't switch to B's", async () => {
    await as(b.people.owner, { outlet: b.outlet });
    expect(await redirectOf(() => addOutletAction(null, form({ name: a.name })))).toBe('/today');
    const theirs = (await getViewer())!;
    expect(theirs.outlets.map((o) => o.name).sort()).toEqual([a.name, b.name].sort());
    expect(theirs.outlets.every((o) => o.businessId === b.business)).toBe(true);
    const twin = theirs.outlets.find((o) => o.name === a.name)!;
    expect(twin.id).not.toBe(a.outlet);

    await as(a.people.owner);
    expect((await getViewer())!.outlets.map((o) => o.id)).toEqual([a.outlet]);
    expect(await redirectOf(() => switchOutlet(form({ outletId: twin.id })))).toBe('/');
    expect(cookieJar().get('ki_outlet')).toBeUndefined();
    // An outlet cookie naming B's outlet is ignored: A's owner stays at A.
    for (const outlet of [twin.id, b.outlet]) {
      await as(a.people.owner, { outlet });
      expect((await getViewer())!.outlet?.id).toBe(a.outlet);
    }
  });
});

describe('Slack and the emailed POS report', () => {
  it("an alert is queued for Slack only in a business with Slack on; B's GM still gets it in the app", async () => {
    for (const w of [a, b]) {
      await as(w.people.chef);
      const o = await placeOrders({ forDate: today(), requestId: null, note: '', groups: [{ supplierId: w.suppliers.veg, items: [{ item: 'Coriander (bunch)', qty: '6' }] }] });
      if (o.kind !== 'sent') throw new Error(`order not placed: ${o.message}`);
    }
    expect(await told(a, 'gm', /New order to approve/)).toBe(true);
    expect(await told(b, 'gm', /New order to approve/)).toBe(true);
    const queued = (w: World) => select<{ title: string }>('service', `slack_outbox?select=title&outlet_id=eq.${w.outlet}&kind=eq.order`);
    expect((await queued(a)).map((r) => r.title)).toContain('New order to approve');
    expect(await queued(b)).toEqual([]);
  });

  it("the 7:00 job posts nothing for B, for neither of its outlets; A's owner has their summary, once", async () => {
    const channels = { SLACK_CHANNEL_OWNER: 'C_OWNER', SLACK_CHANNEL_MANAGERS: 'C_MANAGERS', SLACK_CHANNEL_TEAM: 'C_TEAM' };
    const before = slackPosts.length;
    Object.assign(process.env, channels);
    try { await morning(); } finally { for (const k of Object.keys(channels)) delete process.env[k]; }
    const posts = slackPosts.slice(before).filter((p) => p.method === 'chat.postMessage');
    // Nothing names B: not its payments due, not its owner's summary.
    expect(posts.filter((p) => JSON.stringify(p.body).includes(b.name))).toEqual([]);
    // B's second outlet has A's name (see "Outlets" above), so a summary for it would be a second one with A's name.
    expect(posts.filter((p) => p.body.channel === 'C_OWNER' && p.body.text === `${a.name}: good morning`)).toHaveLength(1);
  }, 120_000);

  it('an emailed report reaches only a business that takes reports by email, even when both print the same name; with both taking email, it reaches neither', async () => {
    const posName = `POS TENANCY ${a.outlet.slice(0, 6).toUpperCase()}`;
    await as(a.people.owner);
    expect(await saveOutletAction(null, form({ posTag: posName }))).toEqual({ ok: true });
    await as(b.people.owner, { outlet: b.outlet });
    expect(await saveOutletAction(null, form({ posTag: posName }))).toEqual({ ok: true }); // unique within a business only

    const subject = `Day end ${randomUUID().slice(0, 6)}`;
    expect(await emailReport(subject, [posName, 'Gross Sales 1,20,000.00', 'Card 1,20,000.00'])).toBe('stored and filed');
    const [filed] = await select<{ outlet_id: string | null }>('service', `pos_emails?select=outlet_id&subject=eq.${encodeURIComponent(subject)}`);
    expect(filed).toEqual({ outlet_id: a.outlet });
    expect(await emailedReport(a.people.gm.id, a.outlet, today())).toMatchObject({ subject });
    expect(await told(a, 'gm', /POS report came by email/)).toBe(true);
    expect(await emailedReport(b.people.gm.id, b.outlet, today())).toBeNull();
    expect(await told(b, 'gm', /POS report/)).toBe(false);
    expect(await told(b, 'owner', /POS report/)).toBe(false);

    // B switched to taking reports by email too: a report with that name could be either's, so it goes to neither.
    psql(`update public.businesses set pos_email_enabled = true where id = ${sqlText(b.business)};`);
    try {
      const again = `Day end ${randomUUID().slice(0, 6)}`;
      expect(await emailReport(again, [posName, 'Gross Sales 90,000.00'])).toBe('stored: no outlet named on it');
      const [kept] = await select<{ id: number; outlet_id: string | null }>('service', `pos_emails?select=id,outlet_id&subject=eq.${encodeURIComponent(again)}`);
      expect(kept).toMatchObject({ outlet_id: null });
      const [noted] = await select<{ detail: { matches: number } }>('service', `audit_log?select=detail&action=eq.pos_email_unmatched&detail->>pos_email=eq.${kept!.id}`);
      expect(noted?.detail.matches).toBe(2);
    } finally {
      psql(`update public.businesses set pos_email_enabled = false where id = ${sqlText(b.business)};`);
    }
  });
});

describe('Limits and reading', () => {
  it("each business keeps its own limits: A's new limits change nothing at B, B can't sign A's version, and B may use the same version name for its own", async () => {
    const version = `policy-8.${Math.floor(Math.random() * 1000)}`;
    const from = plusDays(today(), 400);
    await as(a.people.accountant);
    expect(await proposeLimits(version, from, { noOrderLimit: '1,00,000' }, 'Bigger orders')).toEqual({ ok: true });
    await as(b.people.accountant);
    expect(await signLimits(version)).toEqual({ ok: false, message: 'No such version.' });
    await as(a.people.owner);
    expect(await signLimits(version)).toEqual({ ok: true });

    expect(await activePolicy(a.outlet, from)).toMatchObject({ version, noOrderLimit: 10_000_000 });
    const atB = await activePolicy(b.outlet, from);
    expect(atB.version).not.toBe(version);
    expect(atB).toMatchObject({ noOrderLimit: 2_500_000, cashTolerance: 50_000 });
    expect((await listPolicies(b.people.owner.id)).map((p) => p.version)).not.toContain(version);

    // The same version name at B is B's own, with B's own figures, waiting for B's owner.
    await as(b.people.accountant);
    expect(await proposeLimits(version, from, { cashTolerance: '₹300' }, '')).toEqual({ ok: true });
    const mine = (await listPolicies(b.people.owner.id)).filter((p) => p.version === version);
    expect(mine).toEqual([expect.objectContaining({ body: expect.objectContaining({ cashTolerance: 30_000, noOrderLimit: 2_500_000 }), signed_by: [b.people.accountant.id] })]);
    const theirs = (await listPolicies(a.people.owner.id)).filter((p) => p.version === version);
    expect(theirs).toEqual([expect.objectContaining({ body: expect.objectContaining({ noOrderLimit: 10_000_000, cashTolerance: 50_000 }) })]);
    expect(await activePolicy(a.outlet, from)).toMatchObject({ version, noOrderLimit: 10_000_000, cashTolerance: 50_000 });
  });

  it("B's owner reads nothing of A's through the database's own rules: its outlet, business, suppliers, books or emailed reports; A's owner reads them", async () => {
    const asB = { personId: b.people.owner.id };
    const asA = { personId: a.people.owner.id };
    for (const query of [`outlets?select=id&id=eq.${a.outlet}`, `businesses?select=id&id=eq.${a.business}`, `suppliers?select=id&outlet_id=eq.${a.outlet}`,
      `journal_entries?select=id&outlet_id=eq.${a.outlet}`, `pos_emails?select=id&outlet_id=eq.${a.outlet}`]) {
      expect(await select(asB, query), query).toEqual([]);
      expect((await select(asA, query)).length, query).toBeGreaterThan(0);
    }
  });
});
