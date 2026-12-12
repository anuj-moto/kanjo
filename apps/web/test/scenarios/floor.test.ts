import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePin, type PaymentMethod } from '@kanjo/core';
import { as, cookieJar, redirectOf, settle, signedOut } from '../support/next';
import { psql } from '../support/stack';
import { serviceRpc, serviceSelect } from '../support/rest';
import { sqlText, world, type FloorWorld, type Person, type World } from '../support/world';
import { plusDays, today } from '../support/views';
import { askForBill, cancel, feed, order, orderId, phone } from '../support/guest';
import { livePings } from '@/server/live';
import {
  saveCategoryAction,
  saveDishAction,
  saveGuestPageAction,
  saveStationAction,
  setAvailableAction,
} from '@/app/(app)/menu/actions';
import { replaceCodeAction, saveTableAction } from '@/app/(app)/tables/actions';
import {
  acceptGuestOrder,
  askDiscount,
  cancelDishes,
  decideApproval,
  declineGuestOrder,
  markServed,
  payBill,
  reopenPaidBill,
  sendStaffOrder,
  voidDishes,
  withdrawDiscountRequest,
} from '@/app/(app)/floor/actions';
import { markDish, moveTicket } from '@/app/(app)/station/actions';
import { GET as floorFeedRoute } from '@/app/(app)/floor/feed/route';
import { GET as stationFeedRoute } from '@/app/(app)/station/feed/route';
import {
  approveCashDifference,
  buildSalesReport,
  closeTheDay,
  payOutTips,
  saveBanking,
  saveCashNote,
  saveCount,
  saveSlip,
} from '@/app/(app)/close/actions';
import { changeDuties, newPerson } from '@/app/(app)/people/actions';
import { saveSettingsAction, setSalesSourceAction } from '@/app/platform/actions';
import { signIn } from '@/app/actions';
import Home from '@/app/page';
import FloorPage from '@/app/(app)/floor/page';
import StationPage from '@/app/(app)/station/page';
import MenuPage from '@/app/(app)/menu/page';
import TablesPage from '@/app/(app)/tables/page';
import TableBill from '@/app/(app)/table-bills/[id]/page';
import PrintBill from '@/app/(app)/floor/visit/[id]/print/page';
import GuestPage from '@/app/t/[token]/page';
import { closeState, tipsOwed, type TablesDay } from '@/server/close';
import { categoriesAt, dishesAt, stationsAt } from '@/server/menu';
import { appOrigin, guestLink, tablesAt } from '@/server/tables';
import { NO_DEVICE, menu, view } from '@/server/guest';
import { requireFloor, type Board, type PaymentPart, type StationBoard, type VisitDetail } from '@/server/floor';
import { canServe } from '@/server/session';
import { dutiesAt } from '@/lib/duties';
import { staffHome } from '@/lib/account-types';
import { sign } from '@/lib/signed-cookie';
import { PLATFORM_COOKIE } from '@/server/platform/session';
import { gstinCheckCharacter } from '@/server/platform/rules';

// The floor, end to end, at an Indian restaurant that runs its own tables (Kanjō M2): the owner sets up the menu, the
// tables and the guest page; guests order from the QR code on their own phones through the table's route handlers;
// the waiter accepts or declines, takes orders, serves and takes payment; the cook works the station; the GM decides
// voids and discounts and reopens a bill; the night closes from the paid bills. Everything goes through the app's own
// server actions, route handlers and server functions, as each person; the service key only reads, to check.
// Live updates are recorded (KANJO_LIVE=record), so each step that must tell the other screens is seen to ping them.
// The business: GST 5% (CGST 2.5% + SGST 2.5%), a 10% service charge and a ₹1,000 discount limit, set from the console.

/** The business day the story runs on, read once: a run that crosses 06:00 IST still checks one day throughout. */
let pinnedDay = '';
const day = () => pinnedDay;
const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
/** The answer, when it is the success it should be (the refusal's words show if it isn't). */
function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
}
/** Acts as this person (their session cookie only) and waits for anything queued with after(). */
async function by<T>(p: Person, run: () => Promise<T>): Promise<T> {
  await as(p);
  const r = await run();
  await settle();
  return r;
}
/** Paise as a person types rupees: "739.20", "1,000" stays as typed elsewhere. */
const rupees = (k: number) => (k % 100 ? (k / 100).toFixed(2) : String(k / 100));
/** The financial year an invoice number carries, as `yy-yy`: April to March. */
function fyOf(d: string) {
  const [y, m] = d.split('-').map(Number) as [number, number];
  const start = m < 4 ? y - 1 : y;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}
const card = (amount: number, tip = 0): PaymentPart => ({
  method: 'card',
  amount_kobo: amount,
  tip_kobo: tip,
  tendered_kobo: null,
});
const part = (method: PaymentMethod, amount: number, tip = 0, tendered: number | null = null): PaymentPart => ({
  method,
  amount_kobo: amount,
  tip_kobo: tip,
  tendered_kobo: tendered,
});

// ---------------------------------------------------------------- the staff screens' own reads (their feed routes)

async function board(p: Person): Promise<Board> {
  await as(p);
  const r = await floorFeedRoute(new Request('http://localhost:3000/floor/feed'));
  expect(r.status).toBe(200);
  return r.json() as Promise<Board>;
}
async function bill(p: Person, visit: string): Promise<VisitDetail> {
  await as(p);
  const r = await floorFeedRoute(new Request(`http://localhost:3000/floor/feed?visit=${visit}`));
  expect(r.status).toBe(200);
  return r.json() as Promise<VisitDetail>;
}
async function station(p: Person): Promise<StationBoard> {
  await as(p);
  const r = await stationFeedRoute(new Request('http://localhost:3000/station/feed'));
  expect(r.status).toBe(200);
  return r.json() as Promise<StationBoard>;
}

// ---------------------------------------------------------------- what the database holds (read with the service key, to check)

interface LineRow {
  id: number;
  name: string;
  status: string;
  ticket_id: number | null;
  station_id: string | null;
  price_kobo: number;
}
const linesOf = (orderNo: number) =>
  serviceSelect<LineRow>(
    `table_order_lines?select=id,name,status,ticket_id,station_id,price_kobo&order_id=eq.${orderNo}&order=id`,
  );
const ticketsOf = (orderNo: number) =>
  serviceSelect<{ id: number; station_id: string; status: string }>(
    `station_tickets?select=id,station_id,status&order_id=eq.${orderNo}&order=id`,
  );
interface VisitRow {
  id: string;
  table_id: string;
  status: string;
  business_date: string;
  covers: number | null;
  invoice_no: string | null;
  invoice_fy: string | null;
  invoice_seq: number | null;
  total_kobo: number | null;
  tips_kobo: number | null;
  gst_rate_bp: number | null;
  service_charge_bp: number | null;
  reopened_count: number;
  live_key: string;
}
const visitRow = async (id: string) =>
  (
    await serviceSelect<VisitRow>(
      `visits?select=id,table_id,status,business_date,covers,invoice_no,invoice_fy,invoice_seq,total_kobo,tips_kobo,gst_rate_bp,service_charge_bp,reopened_count,live_key&id=eq.${id}`,
    )
  )[0]!;
const devicesAt = async (table: string) =>
  (await serviceSelect<{ device_id: string }>(`visit_devices?select=device_id&table_id=eq.${table}`)).length;
const pingedSince = (mark: number) => livePings.slice(mark);
/** A business day as the database names it in a message (day_label): "Sun 20 Dec". */
const dayLabel = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  return `${'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[t.getUTCDay()]} ${t.getUTCDate()} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[t.getUTCMonth()]}`;
};
/** The bell's floor alerts with this title that this outlet's GM or owner has had. */
const told = async (at: FloorWorld, role: 'gm' | 'owner', title: string) =>
  (
    await serviceSelect<{ title: string; body: string; link: string }>(
      `notifications?select=title,body,link&person_id=eq.${at.people[role].id}&outlet_id=eq.${at.outlet}&kind=eq.floor&order=id`,
    )
  ).filter((n) => n.title === title);

// ---------------------------------------------------------------- the element tree a page returns (nothing is rendered)

function* propsIn(node: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(node)) {
    for (const n of node) yield* propsIn(n);
    return;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const props = (node as { props: Record<string, unknown> }).props;
  yield props;
  for (const value of Object.values(props)) yield* propsIn(value);
}
function textsIn(node: unknown): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (typeof n === 'string' || typeof n === 'number') {
      out.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (n && typeof n === 'object' && 'props' in n)
      for (const v of Object.values((n as { props: Record<string, unknown> }).props)) walk(v);
  };
  walk(node);
  return out;
}
/** The amount shown in a Row with this label (its child is <Money kobo={…} />). */
const rowAmount = (tree: unknown, label: string) => {
  const row = [...propsIn(tree)].find((p) => p.label === label);
  return row ? (row.children as { props: { kobo: number } }).props.kobo : undefined;
};

// ---------------------------------------------------------------- the platform console (its admins are written straight in)

interface Admin {
  id: string;
}
function newAdmin(): Admin {
  const a = { id: randomUUID(), phone: `+917${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}` };
  psql(`
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      (${sqlText(a.id)}, 'Meera (platform)', ${sqlText(a.phone)}, extensions.crypt(${sqlText(makePin())}, extensions.gen_salt('bf', 4)), now());
    insert into public.platform_admins (person_id) values (${sqlText(a.id)});
  `);
  return a;
}
async function asPlatform(a: Admin) {
  signedOut();
  const [p] = await serviceSelect<{ session_version: number }>(`people?select=session_version&id=eq.${a.id}`);
  cookieJar().set(
    PLATFORM_COOKIE,
    await sign(`platform:${a.id}:${p?.session_version ?? 1}:${Math.floor(Date.now() / 1000)}`),
  );
}
const first14 = '27AAACT2727Q1Z'; // Maharashtra
const GSTIN = `${first14}${gstinCheckCharacter(first14)}`;
const settings = (w: World, gstRate: '500' | '1800') =>
  form({
    business: w.business,
    name: w.name,
    legalName: 'Tamarind Table Hospitality Private Limited',
    gstin: GSTIN,
    state: 'Maharashtra',
    gstRate,
    address: 'Hiranandani Gardens, Powai, Mumbai 400076',
    serviceCharge: '10',
    discountLimit: '1,000',
  });

// ---------------------------------------------------------------- the night's cast and what they set up

let w: FloorWorld; // the floor outlet the story runs at
let w2: FloorWorld; // a second floor outlet (another business): the per-outlet limits, then a close with a big cash difference
let w3: FloorWorld; // a third floor outlet that sells nothing: a quiet day still closes
let pos: World; // an outlet that takes its sales from another POS
let admin: Admin;
const previousLive = process.env.KANJO_LIVE;

interface Table {
  id: string;
  label: string;
  token: string;
}
let tables: Record<string, Table> = {};
let otherTable: Table; // w2's table
const dish: Record<'paneer' | 'biryani' | 'dal' | 'naan' | 'chai' | 'soda' | 'lassi' | 'kulfi', string> = {} as never;
let otherSoda = '';
let keys = { floor: '', menu: '' };
let kitchen = '',
  bar = '',
  tandoor = '';

// The story's own state, carried from step to step.
const A = phone('Asha'),
  B = phone('Bilal'),
  C = phone('Chitra');
let visit1 = ''; // table 1: the guests' table
let visit2 = ''; // table 2: the waiter's table, its void, its discounts and its split payment
let invoice2 = '';
let suresh = ''; // the waiter the owner adds

async function tablesWithCodes(person: Person, outlet: string): Promise<Record<string, Table>> {
  const listed = await tablesAt(person.id, outlet);
  const codes = await serviceSelect<{ id: string; token: string }>(
    `dining_tables?select=id,token&outlet_id=eq.${outlet}`,
  );
  return Object.fromEntries(
    listed.map((t) => [t.label, { id: t.id, label: t.label, token: codes.find((c) => c.id === t.id)!.token }]),
  );
}

beforeAll(async () => {
  pinnedDay = today();
  process.env.KANJO_LIVE = 'record';
  w = world('Floor', { salesSource: 'tables' });
  w2 = world('Floor two', { salesSource: 'tables' });
  w3 = world('Floor three', { salesSource: 'tables' });
  pos = world('Floor POS');
  admin = newAdmin();
  // The console sets the business's GST rate, service charge and discount limit (with its legal name and GSTIN).
  await asPlatform(admin);
  expect(await saveSettingsAction(null, settings(w, '500'))).toMatchObject({ ok: true });

  // The second outlet: one drink with no preparation and one table, set up by its owner.
  await as(w2.people.owner);
  ok(await saveCategoryAction({ id: null, name: 'Drinks', active: true }));
  const [drinks] = await categoriesAt(w2.people.owner.id, w2.outlet);
  ok(
    await saveDishAction(
      form({
        id: '',
        categoryId: drinks!.id,
        name: 'Fresh lime soda',
        description: '',
        price: '120',
        prepMinutes: '0',
        stationId: '',
        diet: 'veg',
        active: 'yes',
      }),
    ),
  );
  otherSoda = (await dishesAt(w2.people.owner.id, w2.outlet))[0]!.id;
  ok(await saveTableAction({ id: null, label: '1', seats: '4', active: true }));
  otherTable = (await tablesWithCodes(w2.people.owner, w2.outlet))['1']!;
}, 120_000);

afterAll(() => {
  if (previousLive === undefined) delete process.env.KANJO_LIVE;
  else process.env.KANJO_LIVE = previousLive;
});

describe('The floor: a night of table service, from the menu to the close', () => {
  it('the owner sets up the menu: stations, categories, dishes with price, preparation time and station, a drink with no preparation, the tables and the guest page', async () => {
    await as(w.people.owner);
    ok(await saveGuestPageAction(form({ guestOrdering: 'yes', brandColour: '#7a2e1d', invoiceCode: 'TT' })));
    [keys] = (
      await serviceSelect<{ live_key: string; menu_key: string }>(
        `floor_settings?select=live_key,menu_key&outlet_id=eq.${w.outlet}`,
      )
    ).map((k) => ({ floor: k.live_key, menu: k.menu_key }));

    // The outlet got Kitchen and Bar when it started running tables; the owner adds a tandoor.
    ok(await saveStationAction({ id: null, name: 'Tandoor', kind: 'kitchen', active: true }));
    const stations = await stationsAt(w.people.owner.id, w.outlet);
    expect(stations.map((s) => s.name)).toEqual(['Kitchen', 'Bar', 'Tandoor']);
    [kitchen, bar, tandoor] = ['Kitchen', 'Bar', 'Tandoor'].map((n) => stations.find((s) => s.name === n)!.id) as [
      string,
      string,
      string,
    ];

    for (const name of ['Mains', 'Breads', 'Drinks', 'Desserts'])
      ok(await saveCategoryAction({ id: null, name, active: true }));
    const cats = Object.fromEntries((await categoriesAt(w.people.owner.id, w.outlet)).map((c) => [c.name, c.id]));
    const add = (
      categoryId: string,
      name: string,
      price: string,
      prepMinutes: string,
      stationId: string,
      diet: string,
    ) =>
      saveDishAction(
        form({ id: '', categoryId, name, description: '', price, prepMinutes, stationId, diet, active: 'yes' }),
      );
    ok(await add(cats.Mains!, 'Paneer butter masala', '320', '15', kitchen, 'veg'));
    ok(await add(cats.Mains!, 'Chicken biryani', '450', '20', kitchen, 'non_veg'));
    ok(await add(cats.Mains!, 'Dal makhani', '280', '12', kitchen, 'veg'));
    ok(await add(cats.Breads!, 'Butter naan', '60', '6', tandoor, 'veg'));
    ok(await add(cats.Drinks!, 'Masala chai', '60', '5', bar, 'veg'));
    ok(await add(cats.Drinks!, 'Fresh lime soda', '120', '0', '', 'veg')); // nothing to prepare: no station
    ok(await add(cats.Drinks!, 'Mango lassi', '150', '4', bar, 'veg'));
    ok(await add(cats.Desserts!, 'Kulfi', '140', '0', '', 'veg'));
    // A dish that takes time needs the station that makes it; a price must be a price.
    expect(await add(cats.Mains!, 'Rogan josh', '520', '25', '', 'non_veg')).toMatchObject({
      ok: false,
      message: 'Pick the station that prepares it.',
    });
    expect((await add(cats.Mains!, 'Rogan josh', 'five hundred', '25', kitchen, 'non_veg')).ok).toBe(false);

    const dishes = await dishesAt(w.people.owner.id, w.outlet);
    const idOf = (name: string) => dishes.find((d) => d.name === name)!.id;
    Object.assign(dish, {
      paneer: idOf('Paneer butter masala'),
      biryani: idOf('Chicken biryani'),
      dal: idOf('Dal makhani'),
      naan: idOf('Butter naan'),
      chai: idOf('Masala chai'),
      soda: idOf('Fresh lime soda'),
      lassi: idOf('Mango lassi'),
      kulfi: idOf('Kulfi'),
    });
    const soda = dishes.find((d) => d.id === dish.soda)!;
    expect(soda).toMatchObject({ price_kobo: 12_000, prep_minutes: 0, station_id: null });
    expect(dishes.find((d) => d.id === dish.paneer)).toMatchObject({
      price_kobo: 32_000,
      prep_minutes: 15,
      station_id: kitchen,
    });

    for (let n = 1; n <= 12; n++)
      ok(await saveTableAction({ id: null, label: String(n), seats: n <= 2 ? '4' : '2', active: true }));
    tables = await tablesWithCodes(w.people.owner, w.outlet);
    expect(Object.keys(tables)).toHaveLength(12);
    for (const t of Object.values(tables)) expect(t.token).toMatch(/^[A-Za-z0-9_-]{22}$/);

    // The guest page shows the menu: every active, available dish.
    const shown = await view(tables['1']!.token, NO_DEVICE);
    const names = (await menu(shown!.outlet.id, shown!.menu_rev)).flatMap((c) => c.dishes.map((d) => d.name));
    expect(names).toEqual(
      expect.arrayContaining(['Paneer butter masala', 'Chicken biryani', 'Fresh lime soda', 'Mango lassi', 'Kulfi']),
    );
  });

  it("a dish sold out or switched off disappears from the guest's menu, and the guests' screens are told", async () => {
    await as(w.people.owner);
    const mark = livePings.length;
    ok(await setAvailableAction(dish.lassi, false));
    expect(pingedSince(mark)).toContain(`menu:${keys.menu}`);
    const dishes = await dishesAt(w.people.owner.id, w.outlet);
    const kulfi = dishes.find((d) => d.id === dish.kulfi)!;
    ok(
      await saveDishAction(
        form({
          id: kulfi.id,
          categoryId: kulfi.category_id,
          name: kulfi.name,
          description: '',
          price: '140',
          prepMinutes: '0',
          stationId: '',
          diet: 'veg',
          active: '',
        }),
      ),
    );

    const shown = await view(tables['1']!.token, NO_DEVICE);
    const names = (await menu(shown!.outlet.id, shown!.menu_rev)).flatMap((c) => c.dishes.map((d) => d.name));
    expect(names).toContain('Paneer butter masala');
    expect(names).not.toContain('Mango lassi');
    expect(names).not.toContain('Kulfi');
    // A guest can't order a dish that is sold out.
    const refused = await order(phone('Prankster'), tables['12']!.token, [{ dish_id: dish.lassi, qty: 1 }]);
    expect(refused).toMatchObject({ status: 409, body: { error: 'Mango lassi is sold out.' } });
  });

  it("a table's QR code says <app>/t/<code>: KANJO_APP_URL when it is set, else the address the request came to; it opens the table, and a replaced code stops working at once", async () => {
    const t8 = tables['8']!;
    const was = process.env.KANJO_APP_URL;
    try {
      process.env.KANJO_APP_URL = 'https://order.spiceroute.in/';
      expect(guestLink(await appOrigin(), t8.token)).toBe(`https://order.spiceroute.in/t/${t8.token}`);
      delete process.env.KANJO_APP_URL;
      const link = guestLink(await appOrigin(), t8.token);
      expect(link).toBe(`http://localhost:3000/t/${t8.token}`); // the host the (mocked) request came to
      // What the code says opens the table: the guest routes take the code from that address.
      const code = decodeURIComponent(new URL(link).pathname.split('/')[2]!);
      expect((await feed(phone('Kiran'), code)).status).toBe(200);
    } finally {
      if (was === undefined) delete process.env.KANJO_APP_URL;
      else process.env.KANJO_APP_URL = was;
    }
    await as(w.people.owner);
    ok(await replaceCodeAction(t8.id));
    expect((await feed(phone('Kiran'), t8.token)).status).toBe(404);
    tables = await tablesWithCodes(w.people.owner, w.outlet);
    expect(tables['8']!.token).not.toBe(t8.token);
    expect((await feed(phone('Kiran'), tables['8']!.token)).status).toBe(200);
  });

  it('the waiter (service) and the cook (kitchen) exist; the owner adds another waiter; duties are only the ones the app knows; each lands on their own screen', async () => {
    const duties = async (person: string, outlet = w.outlet) =>
      (
        await serviceSelect<{ duties: string[] }>(
          `memberships?select=duties&person_id=eq.${person}&outlet_id=eq.${outlet}`,
        )
      )[0]?.duties;
    // Every staff member orders and receives; the floor's duties are the ones chosen.
    expect(await duties(w.people.waiter.id)).toEqual(['ordering', 'receiving', 'service']);
    expect(await duties(w.people.cook.id)).toEqual(['kitchen', 'ordering', 'receiving']);
    expect(dutiesAt('tables').map((d) => d.key)).toEqual(['kitchen', 'service']);
    expect(dutiesAt('pos_report').map((d) => d.key)).toEqual([]);

    await as(w.people.owner);
    const digits = `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    ok(await newPerson('Suresh (waiter)', 'staff', ['service'], '', digits, 'IN'));
    const [added] = await serviceSelect<{ id: string }>(
      `people?select=id&phone=eq.${encodeURIComponent(`+91${digits}`)}`,
    );
    suresh = added!.id;
    expect(await duties(suresh)).toEqual(['ordering', 'receiving', 'service']);
    // known_duties: receiving, ordering, kitchen and service. Anything else is refused by the database itself.
    expect(await newPerson('Mystery role', 'staff', ['sommelier'], '', `6${digits.slice(1)}`, 'IN')).toMatchObject({
      ok: false,
      message: 'Unknown duty.',
    });
    ok(await changeDuties(suresh, ['service', 'kitchen']));
    expect(await duties(suresh)).toEqual(['kitchen', 'ordering', 'receiving', 'service']);
    expect(await changeDuties(suresh, ['juggling'])).toMatchObject({ ok: false, message: 'Unknown duty.' });
    ok(await changeDuties(suresh, ['service']));
    // Only the owner manages people.
    await as(w.people.gm);
    expect(await changeDuties(w.people.cook.id, ['kitchen', 'service'])).toMatchObject({
      ok: false,
      message: 'Only the owner manages people.',
    });

    // Where each lands: a waiter on the Floor, a cook at the Station (and nowhere near them at a POS outlet).
    expect(staffHome(['service'], 'tables')).toBe('/floor');
    expect(staffHome(['kitchen'], 'tables')).toBe('/station');
    expect(staffHome(['service'], 'pos_report')).toBe('/home');
    await as(w.people.waiter);
    expect(await redirectOf(() => Home())).toBe('/floor');
    await as(w.people.cook);
    expect(await redirectOf(() => Home())).toBe('/station');
    await as({ ...w.people.waiter, id: suresh });
    expect(await redirectOf(() => Home())).toBe('/floor');
    for (const [who, home] of [
      [w.people.waiter, '/floor'],
      [w.people.cook, '/station'],
    ] as const) {
      signedOut();
      const to = await redirectOf(() =>
        signIn(null, form({ type: 'staff', phone: who.phone.slice(3), pin: who.pin, country: 'IN' })),
      );
      expect(to).toBe(home);
    }
  });

  it("a guest's first view and first feed write nothing: the phone gets its cookie, but no row and no device channel until its first order", async () => {
    const t1 = tables['1']!;
    const first = await view(t1.token, NO_DEVICE);
    expect(first).toMatchObject({
      table: { label: '1' },
      guest_ordering: true,
      joined: false,
      bill_asked: false,
      total_kobo: null,
      orders: [],
    });
    expect(first!.channels).toEqual([`menu:${keys.menu}`]);
    expect(await devicesAt(t1.id)).toBe(0);

    const got = await feed(A, t1.token);
    expect(got.status).toBe(200);
    expect(got.setsCookie).toBe(true);
    expect(got.body.channels).toEqual([`menu:${keys.menu}`]); // reading writes nothing: no row, so no device channel yet
    expect(await devicesAt(t1.id)).toBe(0);
    // Polled again with what it has: nothing changed, an empty 304.
    expect((await feed(A, t1.token, { ifNoneMatch: got.etag! })).status).toBe(304);
    // Only the table's own page may call; an unknown code is not found.
    expect((await feed(A, t1.token, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(
      (await order(A, t1.token, [{ dish_id: dish.chai, qty: 1 }], { headers: { origin: 'https://example.org' } }))
        .status,
    ).toBe(403);
    expect((await feed(A, 'A'.repeat(22))).status).toBe(404);
    expect((await feed(A, 'not-a-code')).status).toBe(404);
  });

  it('a prank order waits for the waiter, who declines it with a reason the guest sees; one phone has one order waiting at a time', async () => {
    const t1 = tables['1']!;
    const mark = livePings.length;
    const prank = orderId(await order(A, t1.token, [{ dish_id: dish.biryani, qty: 6 }]));
    // The first order makes the phone's row at the table, and from then on its feed carries its own channel.
    expect(await devicesAt(t1.id)).toBe(1);
    const aDevice = (await feed(A, t1.token)).body.channels.find((c: string) => c.startsWith('device:'));
    expect(aDevice).toMatch(/^device:/);
    expect(pingedSince(mark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, aDevice]));
    expect(await order(A, t1.token, [{ dish_id: dish.chai, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: 'Your last order is still waiting for the waiter.' },
    });

    const b = await board(w.people.waiter);
    expect(b.orders.find((o) => o.id === prank)).toMatchObject({ tableLabel: '1', hasVisit: false, source: 'guest' });
    expect(b.tables.find((t) => t.label === '1')!.state).toBe('order_waiting');
    expect(await by(w.people.waiter, () => declineGuestOrder(prank, 'no'))).toMatchObject({
      ok: false,
      message: 'Say why, in 3 to 200 characters.',
    });
    expect(await by(w.people.cook, () => declineGuestOrder(prank, 'Not for the kitchen to decide'))).toMatchObject({
      ok: false,
      message: 'Serving tables is not one of your duties here.',
    });
    const before = livePings.length;
    ok(await by(w.people.waiter, () => declineGuestOrder(prank, 'Nobody at this table ordered six biryanis')));
    expect(pingedSince(before)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, aDevice]));

    const seen = await feed(A, t1.token);
    expect(seen.body.joined).toBe(false);
    expect(seen.body.orders.find((o: { id: number }) => o.id === prank)).toMatchObject({
      status: 'declined',
      mine: true,
      decline_reason: 'Nobody at this table ordered six biryanis',
    });
    expect((await linesOf(prank)).every((l) => l.status === 'cancelled')).toBe(true);
    expect(await serviceSelect(`visits?select=id&table_id=eq.${t1.id}`)).toEqual([]);
  });

  it('a real order waits, is accepted with the number of guests, goes to the stations (the drink with no preparation straight to the waiter), and the phone joins the bill', async () => {
    const t1 = tables['1']!;
    const real = orderId(
      await order(A, t1.token, [
        { dish_id: dish.paneer, qty: 1, note: 'Less spicy' },
        { dish_id: dish.soda, qty: 2 },
        { dish_id: dish.chai, qty: 1 },
      ]),
    );
    expect((await feed(A, t1.token)).body.orders.find((o: { id: number }) => o.id === real)).toMatchObject({
      status: 'waiting',
      mine: true,
    });
    expect((await linesOf(real)).every((l) => l.status === 'waiting')).toBe(true);

    // A table with no open bill needs the number of guests.
    expect(await by(w.people.waiter, () => acceptGuestOrder(real, null))).toMatchObject({
      ok: false,
      message: 'Say how many guests are at the table (1 to 99).',
    });
    expect(await by(w.people.waiter, () => acceptGuestOrder(real, 0))).toMatchObject({
      ok: false,
      message: 'Guests are a number from 1 to 99.',
    });
    const mark = livePings.length;
    const accepted = ok(await by(w.people.waiter, () => acceptGuestOrder(real, 3)));
    visit1 = accepted.visit_id;
    const v = await visitRow(visit1);
    expect(v).toMatchObject({ status: 'open', covers: 3, business_date: day(), table_id: t1.id });
    expect(pingedSince(mark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, `visit:${v.live_key}`]));
    expect(pingedSince(mark).some((c) => c.startsWith('device:'))).toBe(true);
    // Accepting again changes nothing.
    expect(ok(await by(w.people.waiter, () => acceptGuestOrder(real, 3))).visit_id).toBe(visit1);

    const lines = await linesOf(real);
    expect(lines.filter((l) => l.name === 'Fresh lime soda').map((l) => [l.status, l.ticket_id])).toEqual([
      ['ready', null],
      ['ready', null],
    ]);
    expect(lines.find((l) => l.name === 'Paneer butter masala')).toMatchObject({ status: 'new', station_id: kitchen });
    expect(lines.find((l) => l.name === 'Masala chai')).toMatchObject({ status: 'new', station_id: bar });
    expect((await ticketsOf(real)).map((t) => t.station_id).sort()).toEqual([kitchen, bar].sort());

    const seen = await feed(A, t1.token);
    expect(seen.body.joined).toBe(true);
    expect(seen.body.channels).toContain(`visit:${v.live_key}`);
    const totals = (await serviceSelect<{ total_kobo: number }>(`rpc/bill_totals?p_visit=${visit1}`))[0]!;
    expect(seen.body.total_kobo).toBe(totals.total_kobo);
    expect(seen.body.orders.find((o: { id: number }) => o.id === real)).toMatchObject({
      status: 'accepted',
      mine: true,
    });
  });

  it("a second phone's first order waits for the waiter (payment waits for it too), and that phone joins once it is accepted", async () => {
    const t1 = tables['1']!;
    expect((await feed(B, t1.token)).body).toMatchObject({ joined: false, orders: [] });
    const second = orderId(
      await order(B, t1.token, [
        { dish_id: dish.dal, qty: 1 },
        { dish_id: dish.naan, qty: 2 },
      ]),
    );
    const bView = (await feed(B, t1.token)).body;
    expect(bView.joined).toBe(false);
    expect(bView.orders.map((o: { id: number; status: string }) => [o.id, o.status])).toEqual([[second, 'waiting']]);
    // The first phone sees the table's accepted orders, not another phone's waiting one.
    expect((await feed(A, t1.token)).body.orders.some((o: { id: number }) => o.id === second)).toBe(false);

    const b = await board(w.people.waiter);
    expect(b.orders.find((o) => o.id === second)).toMatchObject({ tableLabel: '1', hasVisit: true });
    const shown = await bill(w.people.waiter, visit1);
    expect(await by(w.people.waiter, () => payBill(visit1, shown.visit.rev, [card(100)], randomUUID()))).toMatchObject({
      ok: false,
      message: 'An order is waiting at this table: accept or decline it first.',
    });

    ok(await by(w.people.waiter, () => acceptGuestOrder(second, null)));
    const joined = (await feed(B, t1.token)).body;
    expect(joined.joined).toBe(true);
    expect(joined.orders.map((o: { id: number; mine: boolean }) => [o.id, o.mine]).sort()).toEqual(
      [
        [second, true],
        [joined.orders.find((o: { id: number }) => o.id !== second).id, false],
      ].sort(),
    );
    expect(joined.total_kobo).toBe((await feed(A, t1.token)).body.total_kobo);
  });

  it("one waiting order per phone at an outlet, but the same phone may order at another outlet; a cancelled order can't be accepted", async () => {
    const D = phone('Divya');
    const here = orderId(await order(D, tables['3']!.token, [{ dish_id: dish.chai, qty: 1 }]));
    expect(await order(D, tables['4']!.token, [{ dish_id: dish.chai, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: 'Your last order is still waiting for the waiter.' },
    });
    const there = orderId(await order(D, otherTable.token, [{ dish_id: otherSoda, qty: 1 }]));
    // The guest takes both back; taking one back again changes nothing.
    expect((await cancel(D, tables['3']!.token, here)).status).toBe(200);
    expect((await cancel(D, tables['3']!.token, here)).status).toBe(200);
    expect((await cancel(D, otherTable.token, there)).status).toBe(200);
    expect(await cancel(phone('Stranger'), tables['3']!.token, here)).toMatchObject({
      status: 409,
      body: { error: "That order isn't yours to cancel." },
    });
    expect(await by(w.people.waiter, () => acceptGuestOrder(here, 2))).toMatchObject({
      ok: false,
      message: 'The guest cancelled this order.',
    });
    // An order from one outlet is not on another outlet's floor.
    expect(await by(w.people.waiter, () => acceptGuestOrder(there, 2))).toMatchObject({
      ok: false,
      message: 'That order isn’t on the floor.',
    });
  });

  it('a phone may send 6 orders in an hour; the 7th is refused', async () => {
    const E = phone('Esha');
    const t9 = tables['9']!;
    for (let i = 0; i < 6; i++) {
      const id = orderId(await order(E, t9.token, [{ dish_id: dish.soda, qty: 1 }]));
      expect((await cancel(E, t9.token, id)).status).toBe(200);
    }
    expect(await order(E, t9.token, [{ dish_id: dish.soda, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: "That's a lot of orders from this phone in an hour: please ask your waiter." },
    });
  });

  it('three orders from phones not yet on a bill may wait at one table; a fourth is asked to wait a moment', async () => {
    const t10 = tables['10']!;
    const phones = [phone('Farah'), phone('Gopal'), phone('Hema')];
    const ids: number[] = [];
    for (const p of phones) ids.push(orderId(await order(p, t10.token, [{ dish_id: dish.chai, qty: 1 }])));
    expect(await order(phone('Irfan'), t10.token, [{ dish_id: dish.chai, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: 'Orders from this table are already waiting for the waiter: please wait a moment.' },
    });
    for (const [i, p] of phones.entries()) expect((await cancel(p, t10.token, ids[i]!)).status).toBe(200);
  });

  it('60 orders an hour from one connection at an outlet; the 61st is refused there, while another outlet still takes it', async () => {
    const wifi = '203.0.113.61';
    const t11 = tables['11']!;
    for (let i = 0; i < 60; i++) {
      const p = phone(`Wi-Fi guest ${i + 1}`, wifi);
      const id = orderId(await order(p, t11.token, [{ dish_id: dish.soda, qty: 1 }]));
      expect((await cancel(p, t11.token, id)).status).toBe(200);
    }
    expect(await order(phone('Wi-Fi guest 61', wifi), t11.token, [{ dish_id: dish.soda, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: 'Too many orders from this connection: please ask your waiter.' },
    });
    const elsewhere = phone('Wi-Fi guest at another restaurant', wifi);
    const id = orderId(await order(elsewhere, otherTable.token, [{ dish_id: otherSoda, qty: 1 }]));
    expect((await cancel(elsewhere, otherTable.token, id)).status).toBe(200);
  }, 240_000);

  it('with ordering from the table switched off, guests are asked to call the waiter; switched on again, they order', async () => {
    await as(w.people.owner);
    ok(await saveGuestPageAction(form({ guestOrdering: '', brandColour: '#7a2e1d', invoiceCode: 'TT' })));
    const J = phone('Jaya');
    expect((await feed(J, tables['5']!.token)).body.guest_ordering).toBe(false);
    expect(await order(J, tables['5']!.token, [{ dish_id: dish.chai, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: 'Ordering from the table is switched off here: please ask your waiter.' },
    });
    await as(w.people.owner);
    ok(await saveGuestPageAction(form({ guestOrdering: 'yes', brandColour: '#7a2e1d', invoiceCode: 'TT' })));
    expect((await feed(J, tables['5']!.token)).body.guest_ordering).toBe(true);
  });

  it('the station: Start, then Ready, on each whole ticket; the guest sees each step; the waiter serves what is ready', async () => {
    const t1 = tables['1']!;
    const s = await station(w.people.cook);
    const mine = s.tickets.filter((t) => t.tableLabel === '1');
    expect(mine.map((t) => t.stationId).sort()).toEqual([kitchen, bar, kitchen, tandoor].sort());
    expect(mine.every((t) => t.status === 'new')).toBe(true);
    expect(s.stations.map((x) => x.name)).toEqual(['Kitchen', 'Bar', 'Tandoor']);
    // Nothing for the soda: it never went to a station.
    expect(mine.flatMap((t) => t.groups.map((g) => g.name))).not.toContain('Fresh lime soda');

    expect(await by(w.people.cook, () => moveTicket(mine[0]!.id, 'ready'))).toMatchObject({
      ok: false,
      message: 'Start this ticket first.',
    });
    expect(await by(w.people.waiter, () => moveTicket(mine[0]!.id, 'preparing'))).toMatchObject({
      ok: false,
      message: 'Working a station is not one of your duties here.',
    });
    const mark = livePings.length;
    for (const t of mine) ok(await by(w.people.cook, () => moveTicket(t.id, 'preparing')));
    const v = await visitRow(visit1);
    expect(pingedSince(mark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, `visit:${v.live_key}`]));
    const cooking = (await feed(A, t1.token)).body.orders.flatMap(
      (o: { lines: { name: string; status: string; due_at: string | null }[] }) => o.lines,
    );
    expect(cooking.find((l: { name: string }) => l.name === 'Paneer butter masala')).toMatchObject({
      status: 'preparing',
    });
    expect(cooking.find((l: { name: string }) => l.name === 'Paneer butter masala').due_at).not.toBeNull();
    const readyMark = livePings.length;
    for (const t of mine) ok(await by(w.people.cook, () => moveTicket(t.id, 'ready')));
    // Ready tells the floor (the waiter's chime) and the guests' phones.
    expect(pingedSince(readyMark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, `visit:${v.live_key}`]));

    const ready = (await board(w.people.waiter)).ready.find((r) => r.visitId === visit1)!;
    expect(ready.ids).toHaveLength(7); // paneer, two sodas, chai, dal, two naans
    expect(await by(w.people.cook, () => markServed(ready.ids))).toMatchObject({
      ok: false,
      message: 'Serving tables is not one of your duties here.',
    });
    ok(await by(w.people.waiter, () => markServed(ready.ids)));
    const served = (await feed(B, t1.token)).body.orders.flatMap((o: { lines: { status: string }[] }) => o.lines);
    expect(served.every((l: { status: string }) => l.status === 'served')).toBe(true);
    expect((await station(w.people.cook)).tickets.filter((t) => t.tableLabel === '1')).toEqual([]);

    // The cook marks a dish back on, then sold out again; the guest's menu follows.
    ok(await by(w.people.cook, () => markDish(dish.lassi, true)));
    let shown = await view(t1.token, NO_DEVICE);
    expect((await menu(shown!.outlet.id, shown!.menu_rev)).flatMap((c) => c.dishes.map((d) => d.name))).toContain(
      'Mango lassi',
    );
    ok(await by(w.people.cook, () => markDish(dish.lassi, false)));
    shown = await view(t1.token, NO_DEVICE);
    expect((await menu(shown!.outlet.id, shown!.menu_rev)).flatMap((c) => c.dishes.map((d) => d.name))).not.toContain(
      'Mango lassi',
    );
  });

  it("the waiter takes an order at a table: straight to the stations; a dish cancelled before Start, another voided after Start with the GM's approval", async () => {
    const t2 = tables['2']!;
    const lines = [
      { dish_id: dish.biryani, qty: 4, note: null },
      { dish_id: dish.paneer, qty: 2, note: null },
      { dish_id: dish.chai, qty: 2, note: null },
    ];
    const key = randomUUID();
    expect(
      await by(w.people.waiter, () => sendStaffOrder({ table: t2.id, lines, covers: null, note: '', key })),
    ).toMatchObject({ ok: false, message: 'Say how many guests are at the table (1 to 99).' });
    const placed = ok(
      await by(w.people.waiter, () => sendStaffOrder({ table: t2.id, lines, covers: 4, note: 'Anniversary', key })),
    );
    visit2 = placed.visit_id;
    // The same press sent again (a retry) is the same order.
    expect(
      ok(await by(w.people.waiter, () => sendStaffOrder({ table: t2.id, lines, covers: 4, note: 'Anniversary', key })))
        .order_id,
    ).toBe(placed.order_id);
    const sent = await linesOf(placed.order_id);
    expect(sent).toHaveLength(8);
    expect(sent.every((l) => l.status === 'new')).toBe(true); // no waiting: a waiter's order goes straight to the stations

    // Before the kitchen starts, a dish is simply cancelled.
    const paneers = sent.filter((l) => l.name === 'Paneer butter masala');
    expect(ok(await by(w.people.waiter, () => cancelDishes([paneers[0]!.id], 'Guest changed their mind'))).done).toBe(
      1,
    );
    expect(await by(w.people.waiter, () => payBill(visit2, 0, [card(100)], randomUUID()))).toMatchObject({
      ok: false,
      stale: true,
    });

    const tickets = await ticketsOf(placed.order_id);
    const kitchenTicket = tickets.find((t) => t.station_id === kitchen)!;
    const barTicket = tickets.find((t) => t.station_id === bar)!;
    ok(await by(w.people.cook, () => moveTicket(kitchenTicket.id, 'preparing')));
    const biryanis = sent.filter((l) => l.name === 'Chicken biryani');
    // Once it's started, it can't be cancelled: it needs a void, which the GM decides.
    expect(await by(w.people.waiter, () => cancelDishes([biryanis[0]!.id], 'Guest changed their mind'))).toMatchObject({
      ok: false,
      message: "Only a dish the kitchen hasn't started can be cancelled: ask for a void instead.",
    });
    expect(ok(await by(w.people.waiter, () => voidDishes([biryanis[0]!.id], 'Too spicy for the guest')))).toMatchObject(
      { done: 1, approved: false },
    );
    // The GM's bell rings for it (the owner's doesn't: a void is the GM's to decide).
    const voidTold = await told(w, 'gm', 'Void to approve at Table 2');
    expect(voidTold).toHaveLength(1);
    expect(voidTold[0]).toMatchObject({ link: `/floor/visit/${visit2}` });
    expect(voidTold[0]!.body).toContain('Chicken biryani');
    expect(voidTold[0]!.body).toContain('Too spicy for the guest');
    expect(await told(w, 'owner', 'Void to approve at Table 2')).toEqual([]);
    const shown = await bill(w.people.waiter, visit2);
    expect(await by(w.people.waiter, () => payBill(visit2, shown.visit.rev, [card(100)], randomUUID()))).toMatchObject({
      ok: false,
      message: 'A void is waiting for the owner or the GM.',
    });

    const pending = (await board(w.people.gm)).voids.find((x) => x.visitId === visit2)!;
    expect(pending).toMatchObject({ tableLabel: '2', lineName: 'Chicken biryani', reason: 'Too spicy for the guest' });
    expect((await board(w.people.waiter)).voids).toEqual(expect.any(Array));
    expect(await by(w.people.waiter, () => decideApproval('void', pending.id, true, ''))).toMatchObject({
      ok: false,
      message: 'Only the GM or the owner decides this.',
    });
    ok(await by(w.people.gm, () => decideApproval('void', pending.id, true, 'Taken back to the kitchen')));
    expect((await linesOf(placed.order_id)).find((l) => l.id === biryanis[0]!.id)!.status).toBe('voided');

    ok(await by(w.people.cook, () => moveTicket(kitchenTicket.id, 'ready')));
    ok(await by(w.people.cook, () => moveTicket(barTicket.id, 'preparing')));
    const notYet = await bill(w.people.waiter, visit2);
    expect(await by(w.people.waiter, () => payBill(visit2, notYet.visit.rev, [card(100)], randomUUID()))).toMatchObject(
      { ok: false, message: 'Serve every dish before taking payment.' },
    );
    ok(await by(w.people.cook, () => moveTicket(barTicket.id, 'ready')));
    const ready = (await board(w.people.waiter)).ready.find((r) => r.visitId === visit2)!;
    ok(await by(w.people.waiter, () => markServed(ready.ids)));
    expect((await linesOf(placed.order_id)).map((l) => l.status).sort()).toEqual([
      'cancelled',
      'served',
      'served',
      'served',
      'served',
      'served',
      'served',
      'voided',
    ]);
    // A dish that has been served can't be voided: it can only be discounted, within the limit.
    expect(await by(w.people.waiter, () => voidDishes([biryanis[1]!.id], "Guest didn't like it"))).toMatchObject({
      ok: false,
      message: 'A served dish can only be discounted.',
    });
  });

  it('discounts: one within the ₹1,000 limit, the GM approves; one that takes the bill past it waits for the owner, who alone approves it, while the GM may refuse it and the waiter may withdraw it; the bill is worked out in the database', async () => {
    // Within the limit: the GM's bell rings, and the GM approves it.
    const paneer = (await bill(w.people.waiter, visit2)).lines.find(
      (l) => l.name === 'Paneer butter masala' && l.status === 'served',
    )!;
    const within = ok(await by(w.people.waiter, () => askDiscount(visit2, paneer.id, 5_000, 'The dish came out late')));
    expect(within).toMatchObject({ status: 'requested', needs_owner: false });
    expect(await told(w, 'gm', 'Discount to approve at Table 2')).toHaveLength(1);
    const small = (await board(w.people.gm)).discounts.find((x) => x.visitId === visit2 && !x.needsOwner)!;
    expect(small).toMatchObject({ amount_kobo: 5_000, lineName: 'Paneer butter masala' });
    ok(await by(w.people.gm, () => decideApproval('discount', small.id, true, '')));

    // ₹1,100 more takes the bill's discounts past the limit (₹50 approved + ₹1,100): it waits for the owner, whose bell
    // rings, and payment waits for it.
    const askBig = () =>
      by(w.people.waiter, () => askDiscount(visit2, null, 110_000, 'Regular guests, anniversary dinner'));
    expect(ok(await askBig())).toMatchObject({ status: 'requested', needs_owner: true });
    const ownerTold = await told(w, 'owner', 'Discount to approve at Table 2');
    expect(ownerTold).toHaveLength(1);
    expect(ownerTold[0]!.body).toContain('over the limit');
    const shown = await bill(w.people.waiter, visit2);
    expect(await by(w.people.waiter, () => payBill(visit2, shown.visit.rev, [card(100)], randomUUID()))).toMatchObject({
      ok: false,
      message: 'A discount is waiting for the owner or the GM.',
    });
    const first = (await board(w.people.gm)).discounts.find((x) => x.visitId === visit2 && x.needsOwner)!;
    expect(first).toMatchObject({ amount_kobo: 110_000, lineName: null, mine: false });
    expect((await board(w.people.waiter)).discounts.find((x) => x.id === first.id)).toMatchObject({ mine: true });
    // The waiter who asked may withdraw it (another waiter may not); withdrawing it twice changes nothing.
    expect(await by({ ...w.people.waiter, id: suresh }, () => withdrawDiscountRequest(first.id))).toMatchObject({
      ok: false,
      message: 'Only the person who asked for a discount withdraws it.',
    });
    ok(await by(w.people.waiter, () => withdrawDiscountRequest(first.id)));
    ok(await by(w.people.waiter, () => withdrawDiscountRequest(first.id)));
    expect((await board(w.people.gm)).discounts.some((x) => x.id === first.id)).toBe(false);

    // Asked again: the GM can't approve it, but may refuse it.
    ok(await askBig());
    const second = (await board(w.people.gm)).discounts.find((x) => x.visitId === visit2 && x.needsOwner)!;
    expect(await by(w.people.gm, () => decideApproval('discount', second.id, true, ''))).toMatchObject({
      ok: false,
      message: 'Only the owner approves a discount over the limit.',
    });
    ok(await by(w.people.gm, () => decideApproval('discount', second.id, false, 'Ask the owner when she is in')));
    expect(await by(w.people.waiter, () => withdrawDiscountRequest(second.id))).toMatchObject({
      ok: false,
      message: 'This discount was already refused.',
    });

    // Asked a third time, the owner approves it.
    ok(await askBig());
    const third = (await board(w.people.owner)).discounts.find((x) => x.visitId === visit2 && x.needsOwner)!;
    ok(await by(w.people.owner, () => decideApproval('discount', third.id, true, 'For our regulars')));
    const kept = await serviceSelect<{ status: string; note: string | null; decided_by: string }>(
      `bill_discounts?select=status,note,decided_by&visit_id=eq.${visit2}&order=id`,
    );
    expect(kept.map((x) => [x.status, x.note])).toEqual([
      ['approved', null],
      ['refused', 'withdrawn'],
      ['refused', 'Ask the owner when she is in'],
      ['approved', 'For our regulars'],
    ]);
    expect(kept[1]!.decided_by).toBe(w.people.waiter.id);

    // Dishes: 3 biryanis (₹1,350, one voided), 1 paneer (₹320, one cancelled), 2 chais (₹120) = ₹1,790. Discounts ₹1,150.
    // Service 10% of ₹640 = ₹64; CGST and SGST each 2.5% of ₹704 = ₹17.60; total ₹739.20.
    const d = await bill(w.people.waiter, visit2);
    expect(d.bill).toMatchObject({
      dishes_kobo: 179_000,
      discounts_kobo: 115_000,
      service_kobo: 6_400,
      cgst_kobo: 1_760,
      sgst_kobo: 1_760,
      total_kobo: 73_920,
      taxable_kobo: 70_400,
      gst_rate_bp: 500,
      service_charge_bp: 1000,
    });
  });

  it('payment: a bill that changed since it was shown is refused; a split with UPI, cash with change, and a card with a tip; the table is free', async () => {
    const d = await bill(w.people.waiter, visit2);
    const total = d.bill!.total_kobo;
    expect(
      await by(w.people.waiter, () => payBill(visit2, d.visit.rev - 1, [card(total)], randomUUID())),
    ).toMatchObject({ ok: false, message: 'The bill changed — show it again.', stale: true });
    const short = await by(w.people.waiter, () => payBill(visit2, d.visit.rev, [card(70_000)], randomUUID()));
    expect(short).toMatchObject({ ok: false });
    expect((short as { message: string }).message).toMatch(/^The payment adds up to ₹700 but the bill is ₹739\.20\.$/);

    const key = randomUUID();
    const parts = [part('upi_transfer', 30_000), part('cash', 23_920, 0, 50_000), part('card', 20_000, 5_000)];
    const mark = livePings.length;
    const paid = ok(await by(w.people.waiter, () => payBill(visit2, d.visit.rev, parts, key)));
    invoice2 = paid.invoice_no!;
    expect(paid).toMatchObject({ total_kobo: 73_920, change_kobo: 26_080 }); // ₹500 given for ₹239.20
    expect(invoice2).toBe(`TT/${fyOf(day())}/000001`); // the outlet's first bill of the year
    const v = await visitRow(visit2);
    expect(pingedSince(mark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, `visit:${v.live_key}`]));
    // The same payment sent again (a retry) is the same payment.
    expect(ok(await by(w.people.waiter, () => payBill(visit2, d.visit.rev, parts, key))).invoice_no).toBe(invoice2);
    const payments = await serviceSelect<{
      method: string;
      amount_kobo: number;
      tip_kobo: number;
      change_kobo: number | null;
    }>(`bill_payments?select=method,amount_kobo,tip_kobo,change_kobo&visit_id=eq.${visit2}&order=id`);
    expect(payments).toEqual([
      { method: 'upi_transfer', amount_kobo: 30_000, tip_kobo: 0, change_kobo: null },
      { method: 'cash', amount_kobo: 23_920, tip_kobo: 0, change_kobo: 26_080 },
      { method: 'card', amount_kobo: 20_000, tip_kobo: 5_000, change_kobo: null },
    ]);
    expect(v).toMatchObject({
      status: 'paid',
      total_kobo: 73_920,
      tips_kobo: 5_000,
      gst_rate_bp: 500,
      service_charge_bp: 1000,
      invoice_seq: 1,
    });
    expect((await board(w.people.waiter)).tables.find((t) => t.label === '2')).toMatchObject({
      state: 'free',
      visit: null,
    });
  });

  it("the GST invoice: the business's legal name and GSTIN, SAC 996331, the taxable value, CGST and SGST at the rates kept with the bill", async () => {
    await as(w.people.gm);
    const page = async () => TableBill({ params: Promise.resolve({ id: visit2 }) });
    let tree = await page();
    const words = textsIn(tree);
    expect(words).toEqual(expect.arrayContaining(['996331', invoice2, 'Tamarind Table Hospitality Private Limited']));
    expect(words.join(' ')).toContain(GSTIN);
    expect(rowAmount(tree, 'Taxable value')).toBe(70_400);
    expect(rowAmount(tree, 'Service charge at 10%')).toBe(6_400);
    expect(rowAmount(tree, 'CGST at 2.5%')).toBe(1_760);
    expect(rowAmount(tree, 'SGST at 2.5%')).toBe(1_760);
    expect(rowAmount(tree, 'Total')).toBe(73_920);

    // The business moves to 18% GST: the paid bill keeps the rates it was paid at; an open bill is at today's.
    await asPlatform(admin);
    expect(await saveSettingsAction(null, settings(w, '1800'))).toMatchObject({ ok: true });
    await as(w.people.gm);
    tree = await page();
    expect(rowAmount(tree, 'CGST at 2.5%')).toBe(1_760);
    expect(rowAmount(tree, 'CGST at 9%')).toBeUndefined();
    expect((await bill(w.people.waiter, visit1)).bill).toMatchObject({ gst_rate_bp: 1800 });
    await asPlatform(admin);
    expect(await saveSettingsAction(null, settings(w, '500'))).toMatchObject({ ok: true });
    expect((await bill(w.people.waiter, visit1)).bill).toMatchObject({ gst_rate_bp: 500 });
  });

  it("the bill printed for a receipt printer: the waiter opens it for a paid bill and an open one, with the bill's own figures", async () => {
    await as(w.people.waiter);
    const print = (id: string) =>
      PrintBill({ params: Promise.resolve({ id }) }) as Promise<{ props: { d: VisitDetail; printedAt: string } }>;
    const paid = (await print(visit2)).props;
    expect(paid.d.visit).toMatchObject({ status: 'paid', invoice_no: invoice2 });
    expect(paid.d.bill).toMatchObject({
      total_kobo: 73_920,
      taxable_kobo: 70_400,
      cgst_kobo: 1_760,
      sgst_kobo: 1_760,
      gst_rate_bp: 500,
    });
    expect(paid.d.header.gstin).toBe(GSTIN);
    expect(paid.printedAt).toMatch(/\d:\d\d/);
    // An open bill prints too, before payment, with no number yet.
    const open = (await print(visit1)).props;
    expect(open.d.visit).toMatchObject({ status: 'open', invoice_no: null });
    // Not a bill: not found.
    await expect(print(randomUUID())).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('a paid bill reopened by the GM, with a reason, is paid again under the same invoice number', async () => {
    expect(await by(w.people.waiter, () => reopenPaidBill(visit2, 'Guest wanted it all on one card'))).toMatchObject({
      ok: false,
      message: 'Only the GM or the owner decides this.',
    });
    expect(await by(w.people.gm, () => reopenPaidBill(visit2, 'no'))).toMatchObject({
      ok: false,
      message: 'Say why, in 3 to 200 characters.',
    });
    ok(await by(w.people.gm, () => reopenPaidBill(visit2, 'Guest wanted it all on one card')));
    const d = await bill(w.people.waiter, visit2);
    expect(d.visit).toMatchObject({ status: 'open', reopened_count: 1, invoice_no: invoice2 });
    expect(d.payments.every((p) => p.reversed)).toBe(true);
    expect((await board(w.people.waiter)).tables.find((t) => t.label === '2')!.state).not.toBe('free');

    const again = ok(
      await by(w.people.waiter, () => payBill(visit2, d.visit.rev, [card(73_920, 5_000)], randomUUID())),
    );
    expect(again.invoice_no).toBe(invoice2);
    expect(await visitRow(visit2)).toMatchObject({
      status: 'paid',
      invoice_seq: 1,
      reopened_count: 1,
      tips_kobo: 5_000,
    });
    const standing = await serviceSelect<{ method: string }>(
      `bill_payments?select=method&visit_id=eq.${visit2}&reversed_at=is.null`,
    );
    expect(standing).toEqual([{ method: 'card' }]);
  });

  it('several bills paid at the same moment each get their own number, and the series has no gap and no repeat', async () => {
    const labels = ['4', '5', '6', '7', '8'];
    const visits: string[] = [];
    for (const label of labels) {
      const placed = ok(
        await by(w.people.waiter, () =>
          sendStaffOrder({
            table: tables[label]!.id,
            lines: [{ dish_id: dish.soda, qty: 2, note: null }],
            covers: 2,
            note: '',
            key: randomUUID(),
          }),
        ),
      );
      visits.push(placed.visit_id);
      const ready = (await linesOf(placed.order_id)).map((l) => l.id); // no preparation: ready at once
      ok(await by(w.people.waiter, () => markServed(ready)));
    }
    const shown: VisitDetail[] = [];
    for (const v of visits) shown.push(await bill(w.people.waiter, v));
    // Five waiters' phones pressing Confirm at once: the payments run side by side.
    await as(w.people.waiter);
    const paid = await Promise.all(
      shown.map((d) => payBill(d.visit.id, d.visit.rev, [card(d.bill!.total_kobo)], randomUUID())),
    );
    await settle();
    const numbers = paid.map((r) => ok(r).invoice_no!);
    expect(new Set(numbers).size).toBe(labels.length);
    for (const n of numbers) expect(n).toMatch(new RegExp(`^TT/${fyOf(day())}/\\d{6}$`));

    const series = await serviceSelect<{ invoice_seq: number; invoice_no: string; invoice_fy: string }>(
      `visits?select=invoice_seq,invoice_no,invoice_fy&outlet_id=eq.${w.outlet}&invoice_no=not.is.null&order=invoice_seq`,
    );
    expect(series.map((s) => s.invoice_seq)).toEqual(series.map((_, i) => i + 1));
    expect(new Set(series.map((s) => s.invoice_no)).size).toBe(series.length);
    expect(series).toHaveLength(1 + labels.length);
  });

  it("a guest asks for the bill: the floor is told, every phone at the table sees it, and a phone not on the bill can't ask", async () => {
    const t1 = tables['1']!;
    expect(await askForBill(C, t1.token)).toMatchObject({
      status: 409,
      body: { error: "Your waiter hasn't accepted an order from this phone yet." },
    });
    const mark = livePings.length;
    expect((await askForBill(A, t1.token)).status).toBe(200);
    const v = await visitRow(visit1);
    expect(pingedSince(mark)).toEqual(expect.arrayContaining([`floor:${keys.floor}`, `visit:${v.live_key}`]));
    const b = await board(w.people.waiter);
    expect(b.bills.find((x) => x.visitId === visit1)).toMatchObject({ tableLabel: '1' });
    expect(b.tables.find((t) => t.label === '1')!.state).toBe('bill_asked');
    expect((await feed(A, t1.token)).body.bill_asked).toBe(true);
    expect((await feed(B, t1.token)).body.bill_asked).toBe(true);
    expect((await askForBill(B, t1.token)).status).toBe(200); // asking again changes nothing
  });

  it("the night: the count waits for every table and for a report with every bill; the close posts 4000, CGST and SGST, 4100 and 2400 with UPI waiting in clearing, balanced; a table seated after the count is the next day's", async () => {
    const date = day();
    await as(w.people.gm);
    ok(await buildSalesReport(date));
    expect(await saveCount(date, '1000')).toMatchObject({ ok: false, message: 'A table is still open.' });
    let state = await closeState(w.people.gm.id, w.outlet, date, true);
    expect(state.gates.find((g) => g.key === 'tables')).toMatchObject({ ok: false, detail: '1 still open' });

    // Table 1 pays: cash with a ₹20 tip (₹1,000 given) and the rest by UPI.
    const d = await bill(w.people.waiter, visit1);
    const total = d.bill!.total_kobo;
    const cashPart = Math.min(50_000, total - 100);
    const paid = ok(
      await by(w.people.waiter, () =>
        payBill(
          visit1,
          d.visit.rev,
          [part('cash', cashPart, 2_000, cashPart + 2_000 + 10_000), part('upi_transfer', total - cashPart)],
          randomUUID(),
        ),
      ),
    );
    expect(paid.change_kobo).toBe(10_000);
    // The bill is closed: the phone is no longer on it, and sees only its own orders of the last 12 hours (the declined prank).
    const after = (await feed(A, tables['1']!.token)).body;
    expect(after).toMatchObject({ joined: false, bill_asked: false, total_kobo: null });
    expect(after.orders.map((o: { status: string }) => o.status)).toEqual(['declined']);
    expect(after.channels.some((c: string) => c.startsWith('visit:'))).toBe(false);

    await as(w.people.gm);
    expect(await saveCount(date, '1000')).toMatchObject({
      ok: false,
      message: 'The report is older than the bills: build it again.',
    });
    state = await closeState(w.people.gm.id, w.outlet, date, true);
    expect(state.gates.find((g) => g.key === 'tables')!.ok).toBe(true);
    expect(state.gates.find((g) => g.key === 'fresh')).toMatchObject({ ok: false, detail: 'Build the report again' });
    ok(await buildSalesReport(date));
    const [{ report_id: built }] = (await serviceSelect<{ report_id: number }>(
      `day_closes?select=report_id&outlet_id=eq.${w.outlet}&business_date=eq.${date}`,
    )) as [{ report_id: number }];
    ok(await buildSalesReport(date)); // nothing changed: the same report
    expect(
      (
        await serviceSelect<{ report_id: number }>(
          `day_closes?select=report_id&outlet_id=eq.${w.outlet}&business_date=eq.${date}`,
        )
      )[0]!.report_id,
    ).toBe(built);

    const summary = await serviceRpc<TablesDay>('tables_day_summary', { p_outlet: w.outlet, p_date: date });
    expect(summary).toMatchObject({ bills: 7, open_tables: 0, tips: 7_000 });
    expect(summary.card + summary.cash + summary.transfer).toBe(summary.gross - summary.discounts + summary.tips);
    const [report] = await serviceSelect<{
      gross_kobo: number;
      discounts_kobo: number;
      taxes_kobo: number;
      service_charge_kobo: number;
      tips_kobo: number;
      card_kobo: number;
      cash_kobo: number;
      transfer_kobo: number;
      source: string;
    }>(
      `pos_reports?select=source,gross_kobo,discounts_kobo,taxes_kobo,service_charge_kobo,tips_kobo,card_kobo,cash_kobo,transfer_kobo&id=eq.${built}`,
    );
    expect(report).toEqual({
      source: 'tables',
      gross_kobo: summary.gross,
      discounts_kobo: summary.discounts,
      taxes_kobo: summary.taxes,
      service_charge_kobo: summary.service,
      tips_kobo: summary.tips,
      card_kobo: summary.card,
      cash_kobo: summary.cash,
      transfer_kobo: summary.transfer,
    });

    // The card slip includes the card tips; the banking; then the blind count, which includes the cash tips.
    await as(w.people.gm);
    expect(await saveSlip(date, rupees(summary.card - 1))).toMatchObject({ ok: true });
    state = await closeState(w.people.gm.id, w.outlet, date, true);
    expect(state.gates.find((g) => g.key === 'slip')!.ok).toBe(false);
    ok(await saveSlip(date, rupees(summary.card)));
    ok(await saveBanking(date, '1,000', 'HDFC-DEP-FLOOR-1'));
    const expected = await serviceRpc<number>('expected_cash', { p_outlet: w.outlet, p_date: date });
    expect(expected).toBe(10_000_000 + summary.cash - 100_000); // the ₹1,00,000 float, the day's cash with its tips, less ₹1,000 banked
    expect(await saveCount(date, rupees(expected))).toMatchObject({ ok: true, difference: 0 });

    // After the count, today's bills are fixed, and a new table belongs to tomorrow.
    expect(await by(w.people.gm, () => reopenPaidBill(visit2, 'A late change of mind'))).toMatchObject({
      ok: false,
      message: "That day's cash counter is counted: the bill can't be reopened.",
    });
    expect(await by(w.people.gm, () => buildSalesReport(date))).toMatchObject({
      ok: false,
      message: "The cash is already counted, so the report can't change now.",
    });
    const late = ok(
      await by(w.people.waiter, () =>
        sendStaffOrder({
          table: tables['12']!.id,
          lines: [{ dish_id: dish.chai, qty: 2, note: null }],
          covers: 2,
          note: '',
          key: randomUUID(),
        }),
      ),
    );
    expect((await visitRow(late.visit_id)).business_date).toBe(plusDays(date, 1));

    await as(w.people.gm);
    state = await closeState(w.people.gm.id, w.outlet, date, true);
    expect(state.gates.filter((g) => !g.ok)).toEqual([]);
    ok(await closeTheDay(date));

    const [sales] = await serviceSelect<{
      id: number;
      journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
    }>(
      `journal_entries?select=id,journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${w.outlet}&business_date=eq.${date}&entry_type=eq.sales`,
    );
    const lines = sales!.journal_lines;
    const cr = (a: string) => lines.filter((l) => l.account_code === a).reduce((t, l) => t + l.credit_kobo, 0);
    const dr = (a: string) => lines.filter((l) => l.account_code === a).reduce((t, l) => t + l.debit_kobo, 0);
    expect(cr('4000')).toBe(summary.gross - summary.taxes - summary.service);
    expect(cr('4000')).toBe(summary.dishes);
    expect(cr('2310')).toBe(summary.cgst);
    expect(cr('2320')).toBe(summary.sgst);
    expect(cr('2300')).toBe(0);
    expect(cr('4100')).toBe(summary.service);
    expect(cr('2400')).toBe(7_000);
    expect(dr('1010')).toBe(summary.card);
    expect(dr('1000')).toBe(summary.cash);
    // A floor bill's transfers are all UPI: they wait in UPI clearing until the UPI settlement.
    expect(dr('1015')).toBe(summary.transfer);
    expect(dr('1020')).toBe(0);
    expect(dr('4900')).toBe(summary.discounts);
    expect(lines.reduce((t, l) => t + l.debit_kobo, 0)).toBe(lines.reduce((t, l) => t + l.credit_kobo, 0));
  });

  it("the tips owed are paid out from the close page's step, once, however often the form is sent", async () => {
    expect(await tipsOwed(w.people.gm.id, w.outlet)).toBe(7_000);
    const key = randomUUID();
    expect(await by(w.people.waiter, () => payOutTips('50', 'Shared among the floor team', key))).toMatchObject({
      ok: false,
      message: 'Only the GM or the owner pays out tips.',
    });
    expect(await by(w.people.gm, () => payOutTips('50', 'Shared among the floor team', 'not-a-key'))).toMatchObject({
      ok: false,
      message: 'Open the form again.',
    });
    ok(await by(w.people.gm, () => payOutTips('50', 'Shared among the floor team', key)));
    ok(await by(w.people.gm, () => payOutTips('50', 'Shared among the floor team', key))); // sent twice: recorded once
    expect(await by(w.people.gm, () => payOutTips('60', 'Shared among the floor team', key))).toMatchObject({
      ok: false,
      message: 'This payout was already recorded with a different amount, day or note.',
    });
    const entries = await serviceSelect<{
      id: number;
      journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
    }>(
      `journal_entries?select=id,journal_lines(account_code,debit_kobo,credit_kobo)&idempotency_key=eq.${encodeURIComponent(`tips:${w.outlet}:${key}`)}`,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.journal_lines.map((l) => [l.account_code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([
      ['1000', 0, 5_000],
      ['2400', 5_000, 0],
    ]);
    expect(await tipsOwed(w.people.gm.id, w.outlet)).toBe(2_000);
    const tooMuch = await by(w.people.gm, () => payOutTips('100', 'More than is owed', randomUUID()));
    expect(tooMuch).toMatchObject({ ok: false });
    expect((tooMuch as { message: string }).message).toMatch(/^Staff are owed only ₹20 in tips\.$/);
  });

  it("a floor close with a cash difference beyond the GM's limit: the GM explains it, only the owner approves it, then the day closes", async () => {
    const date = day();
    const placed = ok(
      await by(w2.people.waiter, () =>
        sendStaffOrder({
          table: otherTable.id,
          lines: [{ dish_id: otherSoda, qty: 3, note: null }],
          covers: 3,
          note: '',
          key: randomUUID(),
        }),
      ),
    );
    const ready = (await linesOf(placed.order_id)).map((l) => l.id);
    ok(await by(w2.people.waiter, () => markServed(ready)));
    const d = await bill(w2.people.waiter, placed.visit_id);
    const total = d.bill!.total_kobo; // 3 × ₹120 + 5% GST, no service charge at this business
    expect(d.bill).toMatchObject({ dishes_kobo: 36_000, service_kobo: 0, total_kobo: 37_800 });
    ok(
      await by(w2.people.waiter, () =>
        payBill(placed.visit_id, d.visit.rev, [part('card', 17_800), part('cash', total - 17_800)], randomUUID()),
      ),
    );

    await as(w2.people.gm);
    ok(await buildSalesReport(date));
    ok(await saveSlip(date, '178'));
    const expected = await serviceRpc<number>('expected_cash', { p_outlet: w2.outlet, p_date: date });
    expect(await saveCount(date, rupees(expected - 250_000))).toMatchObject({ ok: true, difference: -250_000 }); // ₹2,500 short
    const cashGate = async () =>
      (await closeState(w2.people.gm.id, w2.outlet, date, true)).gates.find((g) => g.key === 'cash')!;
    // Beyond the GM's ₹2,000 the gate, like the database's own refusal, says what is still missing: the GM's explanation
    // first, then the owner's approval.
    expect(await cashGate()).toMatchObject({ ok: false, detail: 'Explain the difference' });
    let refused = await closeTheDay(date);
    expect(refused.ok).toBe(false);
    expect((refused as { message: string }).message).toContain("the cash difference isn't explained");
    expect(await by(w2.people.owner, () => approveCashDifference(date))).toMatchObject({
      ok: false,
      message: 'The GM counts and explains the difference first.',
    });
    await as(w2.people.gm);
    ok(await saveCashNote(date, 'Change given wrongly at the bar'));
    expect(await cashGate()).toMatchObject({ ok: false, detail: 'The owner approves a difference this size' });
    expect(await approveCashDifference(date)).toMatchObject({
      ok: false,
      message: 'Only the owner approves a cash difference this size.',
    });
    refused = await closeTheDay(date);
    expect(refused.ok).toBe(false);
    expect((refused as { message: string }).message).toContain("the owner hasn't approved the cash difference");
    expect((refused as { message: string }).message).not.toContain("isn't explained");
    ok(await by(w2.people.owner, () => approveCashDifference(date)));
    await as(w2.people.gm);
    expect((await cashGate()).ok).toBe(true);
    // Until the day closes, the console won't move the outlet off its tables: its bill is paid, its day isn't closed.
    await asPlatform(admin);
    expect(await setSalesSourceAction(w2.outlet, 'pos_report')).toEqual({
      ok: false,
      message: `This outlet's day of ${dayLabel(date)} isn't closed; close it first.`,
    });
    expect(
      (await serviceSelect<{ sales_source: string }>(`outlets?select=sales_source&id=eq.${w2.outlet}`))[0]!
        .sales_source,
    ).toBe('tables');
    await as(w2.people.gm);
    ok(await closeTheDay(date));
    const [count] = await serviceSelect<{
      journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
    }>(
      `journal_entries?select=journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${w2.outlet}&business_date=eq.${date}&entry_type=eq.cash_count`,
    );
    expect(count!.journal_lines.find((l) => l.account_code === '1000')).toMatchObject({ credit_kobo: 250_000 });
  });

  it('a floor day with no sales: the report of no bills builds, the slip is ₹0, the till holds its float, and the day closes with no sales entry', async () => {
    const date = day();
    await as(w3.people.gm);
    ok(await buildSalesReport(date));
    expect(await serviceRpc<TablesDay>('tables_day_summary', { p_outlet: w3.outlet, p_date: date })).toMatchObject({
      bills: 0,
      gross: 0,
      tips: 0,
    });
    ok(await saveSlip(date, '0'));
    const expected = await serviceRpc<number>('expected_cash', { p_outlet: w3.outlet, p_date: date });
    expect(await saveCount(date, rupees(expected))).toMatchObject({ ok: true, difference: 0 });
    expect((await closeState(w3.people.gm.id, w3.outlet, date, true)).gates.filter((g) => !g.ok)).toEqual([]);
    ok(await closeTheDay(date));
    expect(
      await serviceSelect(
        `journal_entries?select=id&outlet_id=eq.${w3.outlet}&business_date=eq.${date}&entry_type=in.(sales,cash_count)`,
      ),
    ).toEqual([]);
    expect(
      (
        await serviceSelect<{ closed_at: string | null }>(
          `day_closes?select=closed_at&outlet_id=eq.${w3.outlet}&business_date=eq.${date}`,
        )
      )[0]!.closed_at,
    ).not.toBeNull();
  });

  it("the console won't switch an outlet with an open table away from its tables; one with every table paid switches", async () => {
    await asPlatform(admin);
    expect(await setSalesSourceAction(w.outlet, 'pos_report')).toMatchObject({
      ok: false,
      message: 'This outlet has open tables; take their payment first.',
    });
    expect(
      (await serviceSelect<{ sales_source: string }>(`outlets?select=sales_source&id=eq.${w.outlet}`))[0]!.sales_source,
    ).toBe('tables');
    // w2's day closed in the step before; with no day left unclosed, the switch goes through.
    await asPlatform(admin);
    expect(await setSalesSourceAction(w2.outlet, 'pos_report')).toEqual({ ok: true });
  });

  it('at an outlet on the POS report, nobody opens the floor, the station or their actions, and a table code there is not found', async () => {
    // w2 now takes its sales from a POS report: its waiter, cook, GM and owner keep their duties but the floor is gone.
    expect(await by(w2.people.waiter, () => redirectOf(() => Home()))).toBe('/home');
    await as(w2.people.waiter);
    expect((await floorFeedRoute(new Request('http://localhost:3000/floor/feed'))).status).toBe(404);
    await as(w2.people.cook);
    expect((await stationFeedRoute(new Request('http://localhost:3000/station/feed'))).status).toBe(404);
    await as(w2.people.waiter);
    await expect(requireFloor(canServe)).rejects.toThrow('NEXT_NOT_FOUND');
    // The pages themselves: the Floor and the Station aren't there, and Menu and Tables send the owner home.
    await expect(FloorPage()).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(PrintBill({ params: Promise.resolve({ id: randomUUID() }) })).rejects.toThrow('NEXT_NOT_FOUND');
    await as(w2.people.cook);
    await expect(StationPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND');
    await as(w2.people.owner);
    expect(await redirectOf(() => MenuPage())).toBe('/');
    expect(await redirectOf(() => TablesPage())).toBe('/');
    const NO_TABLES = { ok: false, message: 'This outlet doesn’t run tables.' };
    expect(await by(w2.people.waiter, () => acceptGuestOrder(1, 2))).toMatchObject(NO_TABLES);
    expect(await by(w2.people.waiter, () => payBill(randomUUID(), 1, [card(100)], randomUUID()))).toMatchObject(
      NO_TABLES,
    );
    expect(await by(w2.people.cook, () => moveTicket(1, 'preparing'))).toMatchObject(NO_TABLES);
    expect(await by(w2.people.gm, () => decideApproval('void', 1, true, ''))).toMatchObject(NO_TABLES);
    expect(
      await by(w2.people.owner, () => saveCategoryAction({ id: null, name: 'Specials', active: true })),
    ).toMatchObject(NO_TABLES);
    expect(
      await by(w2.people.owner, () => saveTableAction({ id: null, label: '2', seats: '2', active: true })),
    ).toMatchObject(NO_TABLES);
    expect(await by(w2.people.gm, () => buildSalesReport(day()))).toMatchObject({
      ok: false,
      message: 'This outlet’s sales come from its POS report. Enter the report instead.',
    });
    expect(await by(w2.people.gm, () => payOutTips('10', 'Nothing to pay', randomUUID()))).toMatchObject({
      ok: false,
      message: 'This outlet doesn’t run tables, so it has no tips to pay out.',
    });

    // Its table code: the feed answers 404, an order is refused, and the guest page shows the not-found content.
    const K = phone('Kiran');
    expect(await feed(K, otherTable.token)).toMatchObject({
      status: 404,
      body: { error: 'This table’s code isn’t working. Please ask your waiter.' },
    });
    expect(await order(K, otherTable.token, [{ dish_id: otherSoda, qty: 1 }])).toMatchObject({
      status: 409,
      body: { error: "This table's code no longer works." },
    });
    signedOut();
    await expect(GuestPage({ params: Promise.resolve({ token: otherTable.token }) })).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(GuestPage({ params: Promise.resolve({ token: 'B'.repeat(22) }) })).rejects.toThrow('NEXT_NOT_FOUND');

    // An outlet that has always been on the POS report: the same.
    await as(pos.people.gm);
    expect((await floorFeedRoute(new Request('http://localhost:3000/floor/feed'))).status).toBe(404);
    await expect(FloorPage()).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(StationPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await redirectOf(() => MenuPage())).toBe('/');
    expect(await redirectOf(() => TablesPage())).toBe('/');
    expect(await by(pos.people.gm, () => markServed([1]))).toMatchObject(NO_TABLES);
    expect(
      await by(pos.people.owner, () => saveStationAction({ id: null, name: 'Grill', kind: 'kitchen', active: true })),
    ).toMatchObject(NO_TABLES);
  });
});
