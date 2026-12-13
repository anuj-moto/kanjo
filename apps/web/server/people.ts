import { countryOf, readPhone } from '@kanjo/core';
import { today, withinDates, type AccessDates } from './dates';
import { DbError, rpc, select } from './db';

// People at the outlet, as the owner manages them. Switching someone off ends their access at that minute; it is never
// a deletion, and their history keeps their name.

type Who = { personId: string; outletId: string };
export type ActResult = { ok: true } | { ok: false; message: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
const act = (work: Promise<unknown>) =>
  work.then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );

export interface PersonRow {
  person_id: string;
  role: 'staff' | 'gm' | 'owner' | 'accountant';
  duties: string[];
  active_from: string;
  active_to: string | null;
  ended_at: string | null;
  end_reason: string | null;
  people: { display_name: string; email: string | null; phone: string | null } | null;
}
/** Everyone who has held a place at the outlet, read with the service key: only the owner's screen calls this. */
export const peopleAt = (outletId: string) =>
  select<PersonRow>(
    'service',
    `memberships?select=person_id,role,duties,active_from,active_to,ended_at,end_reason,people!memberships_person_id_fkey(display_name,email,phone)&outlet_id=eq.${outletId}&order=role,active_from`,
  );

/**
 * A phone number as sign-in stores it, or a message when it can't be read. Without a country picked: India (+91), where
 * a mobile is exactly ten digits starting 6 to 9, so nobody is saved with a number they could never sign in with.
 */
const phoneOf = (typed: string, country: string): { phone: string | null } | { error: string } => {
  if (!typed.trim()) return { phone: null };
  const r = readPhone(typed, countryOf(country).dial, 'mobile');
  return r.ok ? { phone: r.phone } : { error: r.message };
};

export async function addPerson(
  who: Who,
  name: string,
  role: string,
  duties: string[],
  email = '',
  phone = '',
  country = '',
): Promise<ActResult> {
  const p = phoneOf(phone, country);
  if ('error' in p) return { ok: false, message: p.error };
  return act(
    rpc('service', 'add_person', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_name: name,
      p_role: role,
      p_duties: duties,
      p_email: email || null,
      p_phone: p.phone,
    }),
  );
}
export const setDuties = (who: Who, person: string, duties: string[]) =>
  act(rpc('service', 'set_duties', { p_outlet: who.outletId, p_person: person, p_by: who.personId, p_duties: duties }));
export const switchOff = (who: Who, person: string, reason: string) =>
  act(rpc('service', 'switch_off', { p_outlet: who.outletId, p_person: person, p_by: who.personId, p_reason: reason }));
export const switchOn = (who: Who, person: string, reason: string) =>
  act(rpc('service', 'switch_on', { p_outlet: who.outletId, p_person: person, p_by: who.personId, p_reason: reason }));

export interface Account {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  created_at: string;
  updated_at: string | null;
  pin_set_at: string | null;
  pin_temporary: boolean;
  locked_until: string | null;
  has_pin: boolean;
}
/**
 * One account and every place it holds or held at the outlets the owner owns today. Null for anyone who never held a
 * place at one of them: an owner never reads an account from another business.
 */
export async function accountDetail(personId: string, ownerId: string) {
  const [[account], places, owned] = await Promise.all([
    select<Omit<Account, 'has_pin'> & { pin_hash: string | null }>(
      'service',
      `people?select=id,display_name,email,phone,created_at,updated_at,pin_set_at,pin_temporary,locked_until,pin_hash&id=eq.${encodeURIComponent(personId)}`,
    ).then((rows) => rows.map(({ pin_hash, ...a }) => ({ ...a, has_pin: !!pin_hash }))),
    select<Omit<PersonRow, 'people'> & { outlet_id: string; outlets: { name: string } | null }>(
      'service',
      `memberships?select=person_id,outlet_id,role,duties,active_from,active_to,ended_at,end_reason,outlets(name)&person_id=eq.${encodeURIComponent(personId)}&order=active_from`,
    ),
    select<AccessDates & { outlet_id: string; outlets: { name: string } | null }>(
      'service',
      `memberships?select=outlet_id,active_from,active_to,ended_at,outlets(name)&person_id=eq.${encodeURIComponent(ownerId)}&role=eq.owner`,
    ),
  ]);
  const day = today();
  const ownerOutlets = [
    ...new Map(
      owned
        .filter((m) => withinDates(m, day))
        .map((m): [string, { id: string; name: string }] => [
          m.outlet_id,
          { id: m.outlet_id, name: m.outlets?.name ?? 'Outlet' },
        ]),
    ).values(),
  ];
  const mine = new Set(ownerOutlets.map((o) => o.id));
  const here = places.filter((m) => mine.has(m.outlet_id));
  return account && here.length ? { account, places: here, ownerOutlets } : null;
}

export async function updateAccount(
  by: string,
  person: string,
  name: string,
  email: string,
  phone: string,
  country = '',
): Promise<ActResult> {
  const p = phoneOf(phone, country);
  if ('error' in p) return { ok: false, message: p.error };
  return act(
    rpc('service', 'update_person', {
      p_person: person,
      p_by: by,
      p_name: name,
      p_email: email || null,
      p_phone: p.phone,
    }),
  );
}
export const setAccess = (
  by: string,
  person: string,
  outletId: string,
  role: string,
  duties: string[],
  replace: boolean,
) =>
  act(
    rpc('service', 'set_access', {
      p_person: person,
      p_outlet: outletId,
      p_by: by,
      p_role: role,
      p_duties: duties,
      p_replace: replace,
    }),
  );
export const signOutEverywhere = (by: string, person: string) =>
  act(rpc('service', 'sign_out_everywhere', { p_person: person, p_by: by }));

export interface ActivityRow {
  at: string;
  person_id: string | null;
  kind: string;
  title: string;
  detail: string | null;
  amount_kobo: number | null;
  link: string | null;
}
/** What people did at the outlet, newest first. The database refuses anyone but the owner. */
export const activity = (outletId: string, by: string, person: string | null, days: number, limit = 300) =>
  rpc<ActivityRow[]>('service', 'activity_feed', {
    p_outlet: outletId,
    p_by: by,
    p_person: person,
    p_since: new Date(Date.now() - days * 86_400_000).toISOString(),
    p_limit: limit,
  });
