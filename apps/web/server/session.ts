import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { businessDateFor } from '@kanjo/core';
import { env } from '../lib/env';
import { sign, unsign } from '../lib/signed-cookie';
import { isAccountType, type AccountType } from '../lib/account-types';
import { STAFF_DUTIES } from '../lib/duties';
import { rpc, select } from './db';
import { today, withinDates } from './dates';

export { calendarDate, today } from './dates';

export type Role = 'staff' | 'gm' | 'owner' | 'accountant';
export type SalesSource = 'pos_report' | 'tables';
export interface Person {
  id: string;
  display_name: string;
}
export interface Business {
  id: string;
  name: string;
}
export interface Outlet {
  id: string;
  name: string;
  city?: string | null;
  businessId: string;
  salesSource: SalesSource;
}
export interface Viewer {
  signedIn: Person; // who is signed in
  person: Person; // whose screens are shown: the same person, or someone the owner is viewing as
  readOnly: boolean; // true while the owner views as someone else
  canViewAs: boolean; // the signed-in person owns an outlet today
  canSwitchOutlet: boolean; // the owner and the accountant move between outlets; staff and the GM stay at their own
  mustChangePin: boolean; // signed in with a temporary PIN the owner set: they pick their own before anything else
  business: Business | null; // the business of `outlet`; while paused, the business that is paused
  paused: boolean; // their business is suspended: no outlet and no roles until it is reactivated
  outlets: Outlet[]; // where `person` has access today
  outlet: Outlet | null;
  roles: Role[]; // `person`'s roles at `outlet`
  duties: string[];
  accessEnded: string | null; // the last day of access, when every membership has ended
}

const SESSION = 'kanjo_session';
const VIEW_AS = 'kanjo_view_as';
const OUTLET = 'kanjo_outlet';
const ACCOUNT = 'kanjo_account_type'; // the account type picked at sign-in, so the app opens on that type's screens
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
  secure: process.env.NODE_ENV === 'production',
};
/** A UUID as the database writes ids: 8-4-4-4-12 hex digits (either case). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The session cookie's value, exactly: `<person id>:<session version>`, the version a whole number from 1 (an int in the
 * database, so at most 10 digits). Anything else is no session, a signed bare person id (the view-as value) included.
 */
export const SESSION_VALUE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9]\d{0,9})$/i;

/** The sign-in-as picker exists only for local development, and only against a local database. */
export function devLoginEnabled(): boolean {
  if (process.env.KANJO_DEV_LOGIN !== '1') return false;
  const host = new URL(env('SUPABASE_URL')).hostname;
  return host === '127.0.0.1' || host === 'localhost';
}

/** The session carries the account's session version: when the owner signs someone out everywhere, old sessions stop. */
export async function startSession(
  personId: string,
  how: 'dev' | null = 'dev',
  as: { type?: AccountType; outletId?: string } = {},
) {
  const [p] = await select<{ session_version: number }>(
    'service',
    `people?select=session_version&id=eq.${encodeURIComponent(personId)}`,
  );
  if (!p) return;
  const jar = await cookies();
  jar.set(SESSION, await sign(`${personId}:${p.session_version}`), { ...cookieOptions, maxAge: 60 * 60 * 12 });
  jar.delete(VIEW_AS);
  jar.delete(OUTLET);
  jar.delete(ACCOUNT);
  // Signed in as a chosen account type: open on that type's screens, at an outlet where they hold it.
  if (as.type) jar.set(ACCOUNT, as.type, { ...cookieOptions, maxAge: 60 * 60 * 12 });
  if (as.outletId) jar.set(OUTLET, as.outletId, cookieOptions);
  // A PIN sign-in is logged by the database as it checks the PIN; the developer list logs here.
  if (how)
    await rpc('service', 'log_sign_in', { p_person: personId, p_how: how }).catch(() => {
      /* the activity log is a record, not a gate */
    });
}
export async function endSession() {
  const jar = await cookies();
  for (const name of [SESSION, VIEW_AS, OUTLET, ACCOUNT]) jar.delete(name);
}
export async function setViewAs(personId: string | null) {
  const jar = await cookies();
  if (personId) jar.set(VIEW_AS, await sign(personId), cookieOptions);
  else jar.delete(VIEW_AS);
  jar.delete(OUTLET);
}
export async function setOutlet(outletId: string) {
  (await cookies()).set(OUTLET, outletId, cookieOptions);
}

type BusinessRow = { id: string; name: string; status: 'active' | 'suspended' };
interface MembershipRow {
  outlet_id: string;
  role: Role;
  duties: string[];
  active_from: string;
  active_to: string | null;
  ended_at: string | null;
  outlets: {
    name: string;
    city: string | null;
    business_id: string;
    sales_source: SalesSource;
    businesses: BusinessRow | null;
  } | null;
}
type LiveRow = MembershipRow & { outlets: NonNullable<MembershipRow['outlets']> };

/**
 * A person's memberships, read as them (memberships_self), once per request. The outlet and its business come through
 * row-level security: the database shows an outlet only while the membership is live there and the business is
 * active, so the outlets of a suspended business come back empty.
 */
const memberships = cache((personId: string) =>
  select<MembershipRow>(
    { personId },
    'memberships?select=outlet_id,role,duties,active_from,active_to,ended_at,outlets(name,city,business_id,sales_source,businesses(id,name,status))',
  ),
);

/** Live on `day`: within its dates, and the database shows its outlet (so the business is active). */
const live =
  (day: string) =>
  (m: MembershipRow): m is LiveRow =>
    withinDates(m, day) && m.outlets !== null && m.outlets.businesses?.status !== 'suspended';
/** The outlets a person owns on `day`. */
const ownedOn = (rows: MembershipRow[], day: string) =>
  new Set(
    rows
      .filter(live(day))
      .filter((m) => m.role === 'owner')
      .map((m) => m.outlet_id),
  );
/** Someone's live memberships at these outlets: the only places an owner can view the app as them. */
const sharedWith = async (personId: string, owned: Set<string>, day: string) =>
  (await memberships(personId)).filter(live(day)).filter((m) => owned.has(m.outlet_id));

/** Who is signed in, whose screens they see, and where. Read once per request. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const jar = await cookies();
  const session = SESSION_VALUE.exec((await unsign(jar.get(SESSION)?.value)) ?? '');
  if (!session) return null;
  const [, signedInId = '', version = ''] = session;

  const [row] = await select<Person & { session_version: number; pin_temporary: boolean }>(
    { personId: signedInId },
    'people?select=id,display_name,session_version,pin_temporary',
  ); // people_self
  if (!row || row.session_version !== Number(version)) return null; // signed out everywhere since this session began
  const signedIn: Person = { id: row.id, display_name: row.display_name };

  const day = today();
  const own = await memberships(signedIn.id);
  const owned = ownedOn(own, day);
  const canViewAs = owned.size > 0;

  // View as: only someone with a live membership at an outlet the signed-in owner owns, and only at those outlets, so
  // an owner never sees another business through one of its people. Any other cookie is ignored: they see their own view.
  let person = signedIn;
  let active = own.filter(live(day));
  const viewAsId = canViewAs ? await unsign(jar.get(VIEW_AS)?.value) : null;
  if (viewAsId && viewAsId !== signedIn.id && UUID.test(viewAsId)) {
    const shared = await sharedWith(viewAsId, owned, day);
    const [target] = shared.length
      ? await select<Person>('service', `people?select=id,display_name&id=eq.${viewAsId}`)
      : [];
    if (target) {
      person = target;
      active = shared;
    }
  }

  // Paused: memberships within their dates whose outlets the database hides because the business is suspended. One
  // lookup with the service key confirms it; anything else hidden (a switch-off this very minute) is not a pause.
  let paused = false;
  let business: Business | null = null;
  if (!active.length) {
    const held = [...new Set(own.filter((m) => withinDates(m, day)).map((m) => m.outlet_id))];
    if (held.length) {
      const found = await select<{ businesses: BusinessRow | null }>(
        'service',
        `outlets?select=businesses(id,name,status)&id=in.(${held.join(',')})`,
      );
      const suspended = found.map((o) => o.businesses).find((b) => b?.status === 'suspended');
      if (suspended) {
        paused = true;
        business = { id: suspended.id, name: suspended.name };
      }
    }
  }

  const outlets: Outlet[] = [];
  for (const m of active) {
    if (!outlets.some((o) => o.id === m.outlet_id)) {
      outlets.push({
        id: m.outlet_id,
        name: m.outlets.name,
        city: m.outlets.city,
        businessId: m.outlets.business_id,
        salesSource: m.outlets.sales_source,
      });
    }
  }
  outlets.sort((a, b) => a.name.localeCompare(b.name));
  // Staff (the head chef included) and the GM work at their own outlet: they can't switch, and a stale choice is ignored.
  const canSwitchOutlet = canViewAs || active.some((m) => m.role === 'owner' || m.role === 'accountant');
  const wanted = canSwitchOutlet ? jar.get(OUTLET)?.value : undefined;
  const outlet = outlets.find((o) => o.id === wanted) ?? outlets[0] ?? null;
  const here = active.filter((m) => m.outlet_id === outlet?.id);
  const theirs = here.find((m) => m.outlets.businesses)?.outlets.businesses;
  if (theirs) business = { id: theirs.id, name: theirs.name };

  // The last day of access: the business day of the switch-off, or the end date.
  const ended =
    own
      .map((m) => (m.ended_at ? businessDateFor(new Date(m.ended_at)) : m.active_to))
      .filter((d): d is string => !!d)
      .sort()
      .pop() ?? null;
  return {
    signedIn,
    person,
    readOnly: person.id !== signedIn.id,
    canViewAs,
    canSwitchOutlet,
    mustChangePin: row.pin_temporary,
    business,
    paused,
    outlets,
    outlet,
    roles: [...new Set(here.map((m) => m.role))],
    // Every staff member orders and receives, whatever their membership lists.
    duties: [
      ...new Set([...here.flatMap((m) => m.duties), ...(here.some((m) => m.role === 'staff') ? STAFF_DUTIES : [])]),
    ],
    accessEnded: active.length || paused ? null : ended,
  };
});

/** Whether the signed-in owner may view the app as this person: someone with a live membership at an outlet they own today. */
export async function mayViewAs(v: Viewer, personId: string): Promise<boolean> {
  if (!v.canViewAs || personId === v.signedIn.id || !UUID.test(personId)) return false;
  const day = today();
  return (await sharedWith(personId, ownedOn(await memberships(v.signedIn.id), day), day)).length > 0;
}

/** A screen calls this first. No session: off to sign in. Wrong role: back to the person's home screen. */
export async function requireViewer(allowed?: (v: Viewer) => boolean): Promise<Viewer & { outlet: Outlet }> {
  const viewer = await getViewer();
  if (!viewer) redirect('/login');
  if (!viewer.outlet) redirect('/');
  if (allowed && !allowed(viewer)) redirect('/');
  return viewer as Viewer & { outlet: Outlet };
}

export const has = (v: Viewer, ...roles: Role[]) => v.roles.some((r) => roles.includes(r));

/** The account type picked at sign-in, if any. It only chooses where the app opens; roles still decide everything. */
export async function chosenAccountType(): Promise<AccountType | null> {
  const v = (await cookies()).get(ACCOUNT)?.value;
  return isAccountType(v) ? v : null;
}

/** The outlets the signed-in person owns today: the reach of the owner's own tools, such as Ask Kanjō. */
export async function ownedOutlets(v: Viewer): Promise<Outlet[]> {
  const owned = ownedOn(await memberships(v.signedIn.id), today());
  return v.outlets.filter((o) => owned.has(o.id));
}
/** Every staff member, the GM and the owner can hand in a bill. */
export const canReceive = (v: Viewer) => has(v, 'owner', 'gm', 'staff');
/** The GM clears exceptions; the owner approves what is over a limit and anything the GM entered. */
export const canResolve = (v: Viewer) => has(v, 'owner', 'gm');
/** Every staff member, the GM and the owner can place an order. */
export const canOrder = (v: Viewer) => has(v, 'owner', 'gm', 'staff');
/** The GM approves the chef's orders and sends some on to the owner; the accountant can read them. */
export const canSeeOrders = (v: Viewer) => has(v, 'owner', 'gm', 'accountant');

// The floor: table service, only at an outlet that takes its sales from its own tables. Anywhere else every floor gate
// is shut, whatever the person's roles or duties.
/** The outlet on screen runs tables. */
export const floorOn = (v: Viewer) => v.outlet?.salesSource === 'tables';
/** Waiters (staff with the service duty), the GM and the owner take orders, serve and take payment. */
export const canServe = (v: Viewer) =>
  floorOn(v) && (has(v, 'owner', 'gm') || (has(v, 'staff') && v.duties.includes('service')));
/** Cooks (staff with the kitchen duty), the GM and the owner work the kitchen and bar stations. */
export const canCook = (v: Viewer) =>
  floorOn(v) && (has(v, 'owner', 'gm') || (has(v, 'staff') && v.duties.includes('kitchen')));
/** The GM and the owner keep the menu, the stations and the tables. */
export const canManageMenu = (v: Viewer) => floorOn(v) && has(v, 'owner', 'gm');
/** The GM and the owner see every table bill; the accountant reads them. */
export const canSeeTableBills = (v: Viewer) => floorOn(v) && has(v, 'owner', 'gm', 'accountant');
