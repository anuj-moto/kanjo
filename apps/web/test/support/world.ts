import { randomUUID } from 'node:crypto';
import { makePin } from '@kanjo/core';
import { hmacSha256Hex } from '../../lib/crypto';
import { serviceSelect } from './rest';
import { psql } from './stack';

// A world is one fresh outlet, in a business of its own, with its own team and suppliers, so every scenario file starts
// from nothing and files can run side by side. Setting it up writes rows directly; everything the scenario then does
// goes through the app.

export type RoleKey = 'owner' | 'accountant' | 'gm' | 'receiver' | 'chef';
/** The floor's team, only in a world whose outlet runs tables: their duties exist only at a floor outlet. */
export type FloorRoleKey = 'waiter' | 'cook';
export type SalesSource = 'pos_report' | 'tables';
export interface Person {
  id: string;
  name: string;
  phone: string;
  pin: string;
  role: RoleKey | FloorRoleKey;
}
export interface World {
  outlet: string;
  business: string;
  name: string;
  salesSource: SalesSource;
  people: Record<RoleKey, Person>;
  suppliers: { veg: string; fish: string; drinks: string };
  supplierNames: { veg: string; fish: string; drinks: string };
}
/** A world whose outlet runs tables: the same team plus a waiter and a cook. */
export interface FloorWorld extends World {
  salesSource: 'tables';
  people: Record<RoleKey | FloorRoleKey, Person>;
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

// Indian mobile numbers as sign-in stores them: +91 and ten digits starting 6 to 9. Each is new in this test run, and
// none is one of the local seed's fixed numbers (+91 98000 000xx), so a world never collides with anyone.
const issued = new Set<string>();
function phone(): string {
  for (;;) {
    const n = `+91${6 + Math.floor(Math.random() * 4)}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    if (!issued.has(n) && !n.startsWith('+9198000000')) {
      issued.add(n);
      return n;
    }
  }
}

const TEAM: { key: RoleKey | FloorRoleKey; name: string; role: string; duties: string }[] = [
  { key: 'owner', name: 'Vikram', role: 'owner', duties: '{}' },
  { key: 'accountant', name: 'Priya (accountant)', role: 'accountant', duties: '{}' },
  { key: 'gm', name: 'Kavita (GM)', role: 'gm', duties: '{}' },
  { key: 'receiver', name: 'Ravi (receiver)', role: 'staff', duties: '{receiving}' },
  { key: 'chef', name: 'Sanjay (head chef)', role: 'staff', duties: '{ordering}' },
];
/** Added to the team only when the outlet runs tables. */
const FLOOR_TEAM: typeof TEAM = [
  { key: 'waiter', name: 'Anil (waiter)', role: 'staff', duties: '{service}' },
  { key: 'cook', name: 'Rekha (cook)', role: 'staff', duties: '{kitchen}' },
];

/**
 * A new business and outlet named after the scenario (the emailed POS report switched on), with the owner,
 * an accountant, a GM, a receiver and a head chef (each with an Indian mobile number and a PIN), three approved suppliers
 * on credit terms, and opening balances: ₹1,00,000 cash and ₹1,00,00,000 in the bank.
 *
 * `{ salesSource: 'tables' }` makes the outlet run tables, and adds a waiter (the service duty) and a cook (the kitchen
 * duty). Nothing floor-specific is inserted here: the database's own trigger gives a tables outlet its floor settings
 * and its Kitchen and Bar stations. Without the option the outlet takes its sales from another POS, as before.
 * `{ withoutGm: true }` leaves the GM without a place there (an owner-run outlet): what would wait for the GM waits for the owner.
 */
export function world(label: string, options?: { salesSource?: 'pos_report'; withoutGm?: boolean }): World;
export function world(label: string, options: { salesSource: 'tables' }): FloorWorld;
export function world(label: string, options?: { salesSource?: SalesSource; withoutGm?: boolean }): World;
export function world(label: string, options: { salesSource?: SalesSource; withoutGm?: boolean } = {}): World {
  const salesSource: SalesSource = options.salesSource ?? 'pos_report';
  const team = salesSource === 'tables' ? [...TEAM, ...FLOOR_TEAM] : TEAM;
  const outlet = randomUUID();
  const business = randomUUID();
  const tag = outlet.slice(0, 6);
  const name = `${label} ${tag}`;
  const people = Object.fromEntries(
    team.map((t) => [t.key, { id: randomUUID(), name: t.name, phone: phone(), pin: makePin(), role: t.key }]),
  ) as Record<RoleKey | FloorRoleKey, Person>;
  const suppliers = { veg: randomUUID(), fish: randomUUID(), drinks: randomUUID() };
  const supplierNames = {
    veg: `Fresh Farm Vegetables ${tag}`,
    fish: `Konkan Coast Seafood ${tag}`,
    drinks: `City Beverages ${tag}`,
  };
  psql(`
    insert into public.businesses (id, name, pos_email_enabled) values (${q(business)}, ${q(name)}, true);
    insert into public.outlets (id, name, business_id, sales_source) values (${q(outlet)}, ${q(name)}, ${q(business)}, ${q(salesSource)});
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      ${team.map((t) => `(${q(people[t.key].id)}, ${q(t.name)}, ${q(people[t.key].phone)}, extensions.crypt(${q(people[t.key].pin)}, extensions.gen_salt('bf', 4)), now())`).join(',\n      ')};
    insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
      ${team
        .filter((t) => !(options.withoutGm && t.key === 'gm'))
        .map((t) => `(${q(people[t.key].id)}, ${q(outlet)}, ${q(t.role)}, ${q(t.duties)}, current_date - 30)`)
        .join(',\n      ')};
    insert into public.suppliers (id, outlet_id, name, phone, contact_name, supplies, payment_terms_days) values
      (${q(suppliers.veg)}, ${q(outlet)}, ${q(supplierNames.veg)}, '+919820012301', 'Ramesh', 'Vegetables', 7),
      (${q(suppliers.fish)}, ${q(outlet)}, ${q(supplierNames.fish)}, '+919820012302', 'Sandeep', 'Fish and seafood', 14),
      (${q(suppliers.drinks)}, ${q(outlet)}, ${q(supplierNames.drinks)}, '+919820012303', 'Farhan', 'Drinks', 7);
    select public.post_entry(${q(outlet)}, public.business_date_for(now()), 'opening', 'Opening balances', ${q(`opening:${outlet}`)},
      '[{"account":"1000","debit":10000000},{"account":"1020","debit":1000000000},{"account":"3900","credit":1010000000}]', 'posting-1.0', ${q(people.accountant.id)});
  `);
  return { outlet, business, name, salesSource, people, suppliers, supplierNames };
}

/** The `kanjo_session` cookie the app would set for this person, signed the same way as server/session.ts. */
export async function sessionCookie(personId: string): Promise<string> {
  const [p] = await serviceSelect<{ session_version: number }>(`people?select=session_version&id=eq.${personId}`);
  const value = `${personId}:${p?.session_version ?? 1}`;
  return `${value}.${await hmacSha256Hex(process.env.KANJO_SESSION_SECRET!, value)}`;
}

/** The signed `kanjo_view_as` cookie the owner's "View as" sets. */
export async function viewAsCookie(personId: string): Promise<string> {
  return `${personId}.${await hmacSha256Hex(process.env.KANJO_SESSION_SECRET!, personId)}`;
}

/** Runs SQL at a fixed moment on the database clock, for setting up a past day; the clock is back to real time after. */
export function atClock(moment: string, sql: string): string {
  return psql(`set kanjo.test_clock = ${q(moment)};\n${sql}\nreset kanjo.test_clock;`);
}

export const sqlText = q;
