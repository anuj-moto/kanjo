import { temporaryPin } from '../auth';
import { today, withinDates, type AccessDates } from '../dates';
import { DbError, rpc, select } from '../db';
import { UUID } from '../session';
import {
  REQUIRED_NUMBER,
  no,
  phoneText,
  readOutletName,
  readOwner,
  readReason,
  readSettings,
  type SettingsForm,
} from './rules';
import { requirePlatformAdmin } from './session';

// The businesses as the platform console sees and changes them. Every function here starts with
// requirePlatformAdmin(), so the server's key reads or writes nothing for anyone else. Reads use the server's key
// (platform admins hold no memberships, so row-level security would show them nothing) and take only what the pages
// show; every change goes through a platform function in the database, which checks the admin again and writes the
// audit row.

export type Done = { ok: true } | { ok: false; message: string };

const sentence = (m: string) => {
  const t = m.trim().replace(/^[a-z]/, (c) => c.toUpperCase());
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
/**
 * The database's answer in words, for the console's own pages (behind requirePlatformAdmin()): a few known causes in
 * plain words, otherwise its own message, which says what to fix. Anything but a plain refusal (400 or 409) is logged
 * too, as the error alone: never a PIN, a phone number or a cookie.
 */
function refusal(e: unknown): string {
  if (!(e instanceof DbError) || (e.status !== 400 && e.status !== 409))
    console.error('Platform console: database call failed', e);
  if (!(e instanceof DbError)) return 'Something went wrong. Try again.';
  const m = e.message;
  if (/could not find the function|schema cache/i.test(m))
    return 'The database doesn’t have the platform functions yet. Apply the latest migration, then try again.';
  if (/platform admin/i.test(m) && /\b(not|only)\b/i.test(m))
    return 'Only a platform admin can do that. Sign in again.';
  if (/duplicate key|already exists/i.test(m) && /outlet/i.test(m))
    return 'This business already has an outlet with that name.';
  if (/violates check constraint/i.test(m) && /gstin/i.test(m))
    return 'That GSTIN isn’t in the right shape. Check it and try again.';
  if (/violates (check|foreign key|not-null) constraint/i.test(m))
    return 'The database refused one of the values. Check the form and try again.';
  return sentence(m);
}

/** Reads past the database's 1,000-row page, a page at a time (the query must be ordered). */
async function selectAll<T>(query: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await select<T>('service', `${query}&limit=1000&offset=${offset}`);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

export type BusinessStatus = 'active' | 'suspended';
export type SalesSource = 'pos_report' | 'tables';

export interface BusinessListItem {
  id: string;
  name: string;
  status: BusinessStatus;
  created_at: string;
  outlets: number;
}

/** Every business, newest first, with how many outlets each has. */
export async function listBusinesses(): Promise<BusinessListItem[]> {
  await requirePlatformAdmin();
  const [rows, outlets] = await Promise.all([
    selectAll<Omit<BusinessListItem, 'outlets'>>(
      'businesses?select=id,name,status,created_at&order=created_at.desc,id.asc',
    ),
    selectAll<{ business_id: string | null }>('outlets?select=business_id&order=id.asc'),
  ]);
  const count = new Map<string, number>();
  for (const o of outlets) if (o.business_id) count.set(o.business_id, (count.get(o.business_id) ?? 0) + 1);
  return rows.map((b) => ({ ...b, outlets: count.get(b.id) ?? 0 }));
}

export interface Business {
  id: string;
  name: string;
  legal_name: string | null;
  gstin: string | null;
  address: string | null;
  state: string | null;
  gst_rate_bp: number;
  service_charge_bp: number;
  discount_limit_kobo: number;
  status: BusinessStatus;
  suspended_at: string | null;
  suspended_reason: string | null;
  created_at: string;
}
export interface BusinessOutlet {
  id: string;
  name: string;
  city: string | null;
  sales_source: SalesSource;
}
export interface BusinessOwner {
  id: string;
  name: string;
  phone: string | null;
  live: boolean;
  outlets: string[];
  lockedUntil: string | null;
  temporaryPin: boolean;
}
/** A change the console made to the business: when, the admin's name (`by`), what, and the details the database kept. */
export interface PlatformEvent {
  id: number;
  at: string;
  by: string | null;
  action: string;
  detail: Record<string, unknown>;
}
export interface BusinessDetail {
  business: Business;
  outlets: BusinessOutlet[];
  owners: BusinessOwner[];
  events: PlatformEvent[];
}

const BUSINESS_COLUMNS =
  'id,name,legal_name,gstin,address,state,gst_rate_bp,service_charge_bp,discount_limit_kobo,status,suspended_at,suspended_reason,created_at';
type OwnerMembership = AccessDates & {
  person_id: string;
  outlets: { name: string; business_id: string };
  people: { display_name: string; phone: string | null; locked_until: string | null; pin_temporary: boolean } | null;
};

/** One business: its settings, outlets, owners and the console's last 20 changes to it. Null when there is no such business. */
export async function businessDetail(id: string): Promise<BusinessDetail | null> {
  await requirePlatformAdmin();
  if (!UUID.test(id)) return null;
  const [business] = await select<Business>('service', `businesses?select=${BUSINESS_COLUMNS}&id=eq.${id}`);
  if (!business) return null;
  const [outlets, memberships, audit] = await Promise.all([
    select<BusinessOutlet>(
      'service',
      `outlets?select=id,name,city,sales_source&business_id=eq.${id}&order=created_at.asc,id.asc`,
    ),
    // `!inner`: only memberships at this business's outlets. The person through person_id (memberships also points at
    // people through ended_by, so the link is named). Never the PIN's hash: only whether it is temporary or locked.
    select<OwnerMembership>(
      'service',
      `memberships?select=person_id,active_from,active_to,ended_at,outlets!inner(name,business_id),people!memberships_person_id_fkey(display_name,phone,locked_until,pin_temporary)&role=eq.owner&outlets.business_id=eq.${id}`,
    ),
    select<{ id: number; at: string; actor: string | null; action: string; detail: Record<string, unknown> | null }>(
      'service',
      `audit_log?select=id,at,actor,action,detail&business_id=eq.${id}&detail->>platform=eq.true&order=at.desc,id.desc&limit=20`,
    ),
  ]);

  const day = today();
  const owners = new Map<string, BusinessOwner>();
  for (const m of memberships) {
    const o = owners.get(m.person_id) ?? {
      id: m.person_id,
      name: m.people?.display_name ?? 'Owner',
      phone: m.people?.phone ?? null,
      live: false,
      outlets: [],
      lockedUntil:
        m.people?.locked_until && Date.parse(m.people.locked_until) > Date.now() ? m.people.locked_until : null,
      temporaryPin: !!m.people?.pin_temporary,
    };
    if (withinDates(m, day)) {
      o.live = true;
      if (!o.outlets.includes(m.outlets.name)) o.outlets.push(m.outlets.name);
    }
    owners.set(m.person_id, o);
  }

  // Who made each change: the admins' names, read once.
  const actors = [...new Set(audit.map((a) => a.actor).filter((a): a is string => !!a && UUID.test(a)))];
  const names = new Map(
    (actors.length
      ? await select<{ id: string; display_name: string }>(
          'service',
          `people?select=id,display_name&id=in.(${actors.join(',')})`,
        )
      : []
    ).map((p) => [p.id, p.display_name]),
  );
  const events = audit.map((a) => ({
    id: a.id,
    at: a.at,
    by: a.actor ? (names.get(a.actor) ?? null) : null,
    action: a.action,
    detail: a.detail ?? {},
  }));

  return {
    business,
    outlets,
    owners: [...owners.values()].sort((a, b) => Number(b.live) - Number(a.live) || a.name.localeCompare(b.name)),
    events,
  };
}

export interface NewBusinessForm extends SettingsForm {
  outletName: string;
  ownerName: string;
  ownerPhone: string;
  ownerCountry: string;
}
export type Created =
  | { ok: true; businessId: string; businessName: string; ownerName: string; ownerPhone: string; pin: string }
  | { ok: false; message: string };

/**
 * A new business with its first outlet and its owner. The owner's temporary PIN is made here, from the server's secure
 * random source, and goes back to the admin's screen once; the database keeps only its hash.
 */
export async function createBusiness(f: NewBusinessForm): Promise<Created> {
  const admin = await requirePlatformAdmin();
  const settings = readSettings(f);
  if (!settings.ok) return settings;
  const outlet = readOutletName(f.outletName);
  if (!outlet.ok) return outlet;
  const owner = readOwner(f.ownerName, f.ownerPhone, f.ownerCountry);
  if (!owner.ok) return owner;
  const { name, ...rest } = settings.value;
  const pin = temporaryPin();
  try {
    const r = await rpc<{ business_id: string }>('service', 'create_business', {
      p_by: admin.id,
      p_name: name,
      p_settings: rest,
      p_outlet_name: outlet.value,
      p_owner_name: owner.value.name,
      p_owner_phone: owner.value.phone,
      p_pin: pin,
    });
    return {
      ok: true,
      businessId: r.business_id,
      businessName: name,
      ownerName: owner.value.name,
      ownerPhone: phoneText(owner.value.phone),
      pin,
    };
  } catch (e) {
    return no(refusal(e));
  }
}

/** A business's settings, all saved together. */
export async function saveSettings(businessId: string, f: Required<SettingsForm>): Promise<Done> {
  const admin = await requirePlatformAdmin();
  if (!UUID.test(businessId)) return no('That business isn’t there any more.');
  const settings = readSettings(f);
  if (!settings.ok) return settings;
  // Required here (readSettings would leave a blank number out and keep the old value, a false "saved").
  if (!f.serviceCharge.trim()) return no(REQUIRED_NUMBER.serviceCharge);
  if (!f.discountLimit.trim()) return no(REQUIRED_NUMBER.discountLimit);
  try {
    await rpc('service', 'update_business_settings', {
      p_by: admin.id,
      p_business: businessId,
      p_settings: settings.value,
    });
    return { ok: true };
  } catch (e) {
    return no(refusal(e));
  }
}

/** Suspends a business (with the reason) or reactivates it. While suspended, nobody in it can sign in or change anything. */
export async function setBusinessStatus(
  businessId: string,
  status: BusinessStatus,
  reasonTyped: string,
): Promise<Done> {
  const admin = await requirePlatformAdmin();
  if (!UUID.test(businessId)) return no('That business isn’t there any more.');
  if (status !== 'active' && status !== 'suspended') return no('Choose suspend or reactivate.');
  const reason = readReason(reasonTyped, status === 'suspended');
  if (!reason.ok) return reason;
  try {
    await rpc('service', 'set_business_status', {
      p_by: admin.id,
      p_business: businessId,
      p_status: status,
      p_reason: reason.value,
    });
    return { ok: true };
  } catch (e) {
    return no(refusal(e));
  }
}

/**
 * Another outlet for a business. It starts out taking its sales from another POS; running its own tables (the floor)
 * is chosen on the outlet afterwards (setOutletSalesSource).
 */
export async function addBusinessOutlet(businessId: string, nameTyped: string): Promise<Done> {
  const admin = await requirePlatformAdmin();
  if (!UUID.test(businessId)) return no('That business isn’t there any more.');
  const name = readOutletName(nameTyped);
  if (!name.ok) return name;
  try {
    await rpc('service', 'platform_add_outlet', {
      p_by: admin.id,
      p_business: businessId,
      p_name: name.value,
      p_sales_source: 'pos_report',
    });
    return { ok: true };
  } catch (e) {
    return no(refusal(e));
  }
}

/**
 * Where an outlet's sales come from: another POS (`pos_report`) or its own tables (`tables`, the floor). Choosing
 * tables gives the outlet its floor settings and its Kitchen and Bar stations: the database does that as it saves, and
 * writes the audit row. It refuses a switch while the outlet has an open table, or a business day with sales, a cash
 * count or paid bills that isn’t closed (its refusal comes back as the message).
 */
export async function setOutletSalesSource(outletId: string, source: string): Promise<Done> {
  const admin = await requirePlatformAdmin();
  if (!UUID.test(outletId)) return no('That outlet isn’t there any more.');
  if (source !== 'pos_report' && source !== 'tables') return no('Choose another POS or its own tables.');
  try {
    await rpc('service', 'platform_set_outlet_setting', {
      p_by: admin.id,
      p_outlet: outletId,
      p_key: 'sales_source',
      p_value: source,
    });
    return { ok: true };
  } catch (e) {
    return no(refusal(e));
  }
}

export type NewPin = { ok: true; pin: string } | { ok: false; message: string };

/**
 * A new temporary PIN for an owner of this business (one who is locked out or lost theirs). It ends their sessions; they
 * choose their own PIN at the next sign-in. Only an owner of the business on screen: anyone else is refused here.
 */
export async function newOwnerPin(businessId: string, personId: string): Promise<NewPin> {
  const admin = await requirePlatformAdmin();
  if (!UUID.test(businessId) || !UUID.test(personId)) return no('That owner isn’t part of this business.');
  try {
    const held = await select<{ person_id: string }>(
      'service',
      `memberships?select=person_id,outlets!inner(business_id)&person_id=eq.${personId}&role=eq.owner&outlets.business_id=eq.${businessId}&limit=1`,
    );
    if (!held.length) return no('That person isn’t an owner of this business.');
    const pin = temporaryPin();
    await rpc('service', 'platform_set_pin', { p_by: admin.id, p_person: personId, p_pin: pin });
    return { ok: true, pin };
  } catch (e) {
    return no(refusal(e));
  }
}
