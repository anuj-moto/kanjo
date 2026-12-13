import { cookies } from 'next/headers';
import type { LineStatus, OrderStatus } from '@kanjo/core';
import { env } from '../lib/env';
import { sign, unsign } from '../lib/signed-cookie';
import { rpc, select } from './db';
import { ping } from './live';

// The guest pages at a table (/t/<table code>): the phone's device cookie and the database calls behind them. Server
// only, like everything in server/.
//
// A guest has no account. The table's code (from its QR code) says where they sit; a random device id, kept in a
// signed cookie, says which phone they hold, so each phone sees its own orders until a waiter accepts one and the
// phone joins the table's bill. Everything goes through the guest database functions with the service key, which copy
// dish names, prices and the table from the database: nothing a phone sends is trusted for those. The table's code,
// the device id and the keys never go into a log.

// ---------------------------------------------------------------- the phone's device cookie

const GUEST_COOKIE = 'kanjo_guest';
// `guest:<device id>`, signed: the prefix keeps it from standing in for the view-as cookie (a bare signed person id).
const PREFIX = 'guest:';
const COOKIE = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/t',
  maxAge: 60 * 60 * 12,
};
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/; // crypto.randomUUID()'s shape

/**
 * The device a page reads with before the phone has its own. A page can't set a cookie (Next sets cookies only in route
 * handlers and server actions), so on a phone's first visit the page renders the table for this id, and the phone's
 * first feed or order request gives it its own id and cookie. A new phone has no orders, so the page looks the same.
 * This id is never signed into a cookie and never given to an order.
 */
export const NO_DEVICE = '00000000-0000-0000-0000-000000000000';

async function deviceIn(signed: string | undefined): Promise<string | null> {
  const value = await unsign(signed);
  if (!value?.startsWith(PREFIX)) return null;
  const id = value.slice(PREFIX.length);
  return DEVICE.test(id) ? id : null;
}

/** For the page: this phone's device id from its cookie, or null when it has none yet (or one that isn't ours). */
export async function knownDevice(): Promise<string | null> {
  return deviceIn((await cookies()).get(GUEST_COOKIE)?.value);
}

/**
 * For the route handlers: this phone's device id, a new one when the cookie is missing, invalid or not a guest's. The
 * cookie is set again on every answer, so a phone keeps its device (its orders, its place on the bill) through a meal
 * however long it runs, and is forgotten 12 hours after it was last used. `isNew` says this phone had no device until
 * now.
 */
export async function guestDevice(): Promise<{ device: string; isNew: boolean }> {
  const jar = await cookies();
  const known = await deviceIn(jar.get(GUEST_COOKIE)?.value);
  const device = known ?? crypto.randomUUID();
  jar.set(GUEST_COOKIE, await sign(`${PREFIX}${device}`), COOKIE);
  return { device, isNew: known === null };
}

/** A table's code as the database makes them: 16 random bytes in base64url, 22 characters. Anything else is unknown. */
export const isTableCode = (token: string) => /^[A-Za-z0-9_-]{22}$/.test(token);

// ---------------------------------------------------------------- what the page shows

/** One unit of a dish on an order (the page groups identical ones). */
export interface GuestLine {
  id: number;
  name: string;
  price_kobo: number;
  note: string | null;
  status: LineStatus;
  prep_minutes: number;
  started_at: string | null;
  due_at: string | null;
  ready_at: string | null;
  served_at: string | null;
}
export interface GuestOrder {
  id: number;
  status: OrderStatus;
  mine: boolean;
  placed_at: string;
  decline_reason: string | null;
  lines: GuestLine[];
}
/** The guest page's whole state, exactly as `guest_view` returns it (contract §5). */
export interface GuestView {
  outlet: { id: string; name: string; brand_colour: string | null; logo_path: string | null };
  table: { label: string };
  guest_ordering: boolean;
  /** `<floor_settings.rev>.<floor_settings.menu_rev>`: the feed's ETag. */
  rev: string;
  menu_rev: number;
  /** The live channels this phone may listen to. */
  channels: string[];
  /** One of this phone's orders was accepted at the table's open visit: it sees the whole table's orders and bill. */
  joined: boolean;
  bill_asked: boolean;
  /** The bill's total (`bill_totals`) once joined, else null. */
  total_kobo: number | null;
  orders: GuestOrder[];
}

export type Diet = 'veg' | 'non_veg' | 'egg';
export interface MenuDish {
  id: string;
  name: string;
  description: string | null;
  price_kobo: number;
  diet: Diet | null;
  /** The photo's public address, or null. */
  photo: string | null;
  prep_minutes: number;
}
export interface MenuCategory {
  id: string;
  name: string;
  dishes: MenuDish[];
}

/** The public address of a menu photo or logo: the `menu` storage bucket is public. */
export function menuImage(path: string | null): string | null {
  if (!path) return null;
  return `${env('SUPABASE_URL')}/storage/v1/object/public/menu/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** The table behind a code, as this phone sees it; null for an unknown or switched-off code, or an outlet without tables. */
export async function view(token: string, device: string): Promise<GuestView | null> {
  if (!isTableCode(token)) return null;
  return rpc<GuestView | null>('service', 'guest_view', { p_token: token, p_device: device });
}

// Menus are read by every phone at every refresh of the page, but change only when the outlet's menu_rev goes up: kept
// here by outlet and menu_rev. Five minutes at most, in case a change ever reaches the menu without raising menu_rev.
const MENU_TTL_MS = 5 * 60_000;
const MENUS_KEPT = 100;
const menus = new Map<string, { at: number; categories: MenuCategory[] }>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The outlet's active categories with their active, available dishes, in menu order; categories with none are left out. */
export async function menu(outletId: string, menuRev: number): Promise<MenuCategory[]> {
  if (!UUID.test(outletId)) return [];
  const key = `${outletId}:${menuRev}`;
  const kept = menus.get(key);
  if (kept && Date.now() - kept.at < MENU_TTL_MS) return kept.categories;

  type CategoryRow = { id: string; name: string };
  type DishRow = Omit<MenuDish, 'photo'> & { category_id: string; photo_path: string | null };
  const [rows, dishes] = await Promise.all([
    select<CategoryRow>(
      'service',
      `menu_categories?select=id,name&outlet_id=eq.${outletId}&active=is.true&order=sort.asc,name.asc`,
    ),
    select<DishRow>(
      'service',
      `dishes?select=id,category_id,name,description,price_kobo,diet,photo_path,prep_minutes&outlet_id=eq.${outletId}&active=is.true&available=is.true&order=sort.asc,name.asc`,
    ),
  ]);
  const categories = rows
    .map((c) => ({
      id: c.id,
      name: c.name,
      dishes: dishes
        .filter((d) => d.category_id === c.id)
        .map(({ category_id: _, photo_path, ...d }) => ({ ...d, photo: menuImage(photo_path) })),
    }))
    .filter((c) => c.dishes.length > 0);

  for (const k of menus.keys()) if (k.startsWith(`${outletId}:`)) menus.delete(k); // an older menu_rev of this outlet
  menus.set(key, { at: Date.now(), categories });
  while (menus.size > MENUS_KEPT) menus.delete(menus.keys().next().value as string);
  return categories;
}

// ---------------------------------------------------------------- what a phone does

/** A dish as the phone asks for it: which one, how many, and a note for the kitchen. The database prices it. */
export interface GuestLineInput {
  dish_id: string;
  qty: number;
  note: string | null;
}

/** Sends an order to the waiter; the same key again (a retry) answers the same order without a second one. */
export async function order(
  token: string,
  device: string,
  ip: string | null,
  lines: GuestLineInput[],
  key: string,
): Promise<number> {
  const out = await rpc<{ order_id: number; pings?: string[] }>('service', 'place_guest_order', {
    p_token: token,
    p_device: device,
    p_ip: ip,
    p_lines: lines,
    p_note: null,
    p_key: key,
  });
  ping(out.pings ?? []);
  return out.order_id;
}

/** Takes back one of this phone's own orders while it still waits for the waiter. */
export async function cancel(token: string, device: string, orderId: number): Promise<void> {
  const out = await rpc<{ pings?: string[] }>('service', 'cancel_guest_order', {
    p_token: token,
    p_device: device,
    p_order: orderId,
  });
  ping(out.pings ?? []);
}

/** Asks the waiter for the bill (a phone joined to the table's bill). */
export async function askForBill(token: string, device: string): Promise<void> {
  const out = await rpc<{ pings?: string[] }>('service', 'ask_for_bill', { p_token: token, p_device: device });
  ping(out.pings ?? []);
}
