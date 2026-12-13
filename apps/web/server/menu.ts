import { parseRupees } from '@kanjo/core';
import { DbError, rpc, select } from './db';
import { ping } from './live';
import { UUID, canCook, canManageMenu, floorOn, type Outlet, type Viewer } from './session';
import { MAX_PHOTO_BYTES, PHOTO_TYPES, menuPhotoUrl, putMenuPhoto } from './storage';

// The menu of a floor outlet, kept by the owner and the GM: its categories and dishes, the stations that prepare them
// (Kitchen and Bar to start with), and what the guest page shows (guest ordering, brand colour, logo) with the invoice
// code its bills are numbered with. Reads go through row-level security as the person on screen; every change goes
// through the database's own function as the person signed in, after the gate here, and then pings the screens and
// guest menus that show it.

export type Diet = 'veg' | 'non_veg' | 'egg';
export interface StationRow {
  id: string;
  name: string;
  kind: 'kitchen' | 'bar';
  sort: number;
  active: boolean;
}
export interface CategoryRow {
  id: string;
  name: string;
  sort: number;
  active: boolean;
}
export interface DishRow {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  price_kobo: number;
  prep_minutes: number;
  station_id: string | null;
  diet: Diet | null;
  photo_path: string | null;
  available: boolean;
  active: boolean;
  sort: number;
}
export interface FloorSettingsRow {
  guest_ordering: boolean;
  brand_colour: string | null;
  logo_path: string | null;
  invoice_code: string;
}
export interface Menu {
  settings: (FloorSettingsRow & { logo_url: string | null }) | null;
  stations: StationRow[];
  categories: CategoryRow[];
  dishes: (DishRow & { photo_url: string | null })[];
}

export type MenuResult = { ok: true } | { ok: false; message: string };
type Acting = { by: string; outlet: Outlet } | { message: string };

/**
 * A database refusal as a sentence (they come without capital or full stop); anything else, a plain retry. What isn't a
 * refusal (400 or 409: a function's own refusal or a constraint) is logged first, so a failure on a live night leaves a
 * trace in the server's log.
 */
export function refusal(e: unknown): string {
  if (!(e instanceof DbError && (e.status === 400 || e.status === 409)))
    console.error('Unexpected error behind a refusal:', e);
  return e instanceof DbError
    ? `${e.message.replace(/^[a-z]/, (c) => c.toUpperCase())}.`
    : 'Something went wrong. Try again.';
}
export const VIEWING_AS = 'You are viewing as someone else, so nothing can be changed.';
export const NO_TABLES = 'This outlet doesn’t run tables.';

/** Who may change the menu, stations, tables and guest page here: the owner or the GM of a floor outlet, as themselves. */
export function managing(v: Viewer | null): Acting {
  if (!v?.outlet) return { message: 'Sign in again.' };
  if (v.readOnly) return { message: VIEWING_AS };
  if (!floorOn(v)) return { message: NO_TABLES };
  if (!canManageMenu(v)) return { message: 'Only the owner or the GM changes the menu.' };
  return { by: v.signedIn.id, outlet: v.outlet };
}

/** Runs one database function, pings whatever its answer names, and turns a refusal into a message. */
async function save(
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; id: string | null } | { ok: false; message: string }> {
  try {
    const r = await rpc<{ id?: string | null; pings?: string[] } | null>('service', fn, args);
    ping(r?.pings ?? []);
    return { ok: true, id: r?.id ?? null };
  } catch (e) {
    return { ok: false, message: refusal(e) };
  }
}
const plain = (r: { ok: true } | { ok: false; message: string }): MenuResult =>
  r.ok ? { ok: true } : { ok: false, message: r.message };

/**
 * The sort values after moving `id` one place up (-1) or down (1) in `rows` (already in screen order): only the rows
 * whose value changes. Distinct values are swapped; a list with ties is numbered afresh, 1, 2, 3…
 */
export function reorder<T extends { id: string; sort: number }>(
  rows: T[],
  id: string,
  dir: -1 | 1,
): { row: T; sort: number }[] {
  const i = rows.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= rows.length) return [];
  const a = rows[i]!,
    b = rows[j]!;
  if (rows.every((r, k) => k === 0 || rows[k - 1]!.sort < r.sort))
    return [
      { row: a, sort: b.sort },
      { row: b, sort: a.sort },
    ];
  const next = [...rows];
  next[i] = b;
  next[j] = a;
  return next.map((row, k) => ({ row, sort: k + 1 })).filter(({ row, sort }) => row.sort !== sort);
}
/** The next sort value at the end of a list. */
const endOf = (rows: { sort: number }[]) => rows.reduce((m, r) => Math.max(m, r.sort), 0) + 1;

// ---------------------------------------------------------------- reads

const STATION_COLS = 'id,name,kind,sort,active';
const CATEGORY_COLS = 'id,name,sort,active';
const DISH_COLS =
  'id,category_id,name,description,price_kobo,prep_minutes,station_id,diet,photo_path,available,active,sort';

export const stationsAt = (personId: string, outletId: string) =>
  select<StationRow>({ personId }, `stations?select=${STATION_COLS}&outlet_id=eq.${outletId}&order=sort,name`);
export const categoriesAt = (personId: string, outletId: string) =>
  select<CategoryRow>({ personId }, `menu_categories?select=${CATEGORY_COLS}&outlet_id=eq.${outletId}&order=sort,name`);
export const dishesAt = (personId: string, outletId: string) =>
  select<DishRow>({ personId }, `dishes?select=${DISH_COLS}&outlet_id=eq.${outletId}&order=sort,name`);
export async function floorSettings(personId: string, outletId: string): Promise<FloorSettingsRow | null> {
  const [s] = await select<FloorSettingsRow>(
    { personId },
    `floor_settings?select=guest_ordering,brand_colour,logo_path,invoice_code&outlet_id=eq.${outletId}`,
  );
  return s ?? null;
}

/** Everything the menu screen shows, as the person on screen may read it, with photo addresses worked out. */
export async function menuFor(personId: string, outletId: string): Promise<Menu> {
  const [settings, stations, categories, dishes] = await Promise.all([
    floorSettings(personId, outletId),
    stationsAt(personId, outletId),
    categoriesAt(personId, outletId),
    dishesAt(personId, outletId),
  ]);
  return {
    settings: settings ? { ...settings, logo_url: settings.logo_path ? menuPhotoUrl(settings.logo_path) : null } : null,
    stations,
    categories,
    dishes: dishes.map((d) => ({ ...d, photo_url: d.photo_path ? menuPhotoUrl(d.photo_path) : null })),
  };
}

// ---------------------------------------------------------------- photos

/** A photo from the form, stored in the public menu bucket: its path, or what to fix. Shrunk on the phone first. */
async function storePhoto(outletId: string, file: File): Promise<{ path: string } | { message: string }> {
  if (!PHOTO_TYPES[file.type]) return { message: 'Send the photo as a JPEG, PNG, WebP or HEIC image.' };
  if (file.size > MAX_PHOTO_BYTES)
    return { message: 'The photo is larger than 8 MB. Take it again, or pick a smaller one.' };
  try {
    return { path: (await putMenuPhoto(outletId, await file.arrayBuffer(), file.type)).path };
  } catch (e) {
    return { message: (e as Error).message };
  }
}

// ---------------------------------------------------------------- stations

export interface StationInput {
  id: string | null;
  name: string;
  kind: string;
  active: boolean;
}

/** A new station goes to the end of the list; a change keeps its place. Every field is sent as it should now be. */
export async function saveStation(v: Viewer | null, input: StationInput): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const list = await stationsAt(a.by, a.outlet.id);
  const current = input.id ? list.find((s) => s.id === input.id) : null;
  if (input.id && !current) return { ok: false, message: 'That station isn’t at this outlet.' };
  return plain(
    await save('save_station', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_id: input.id,
      p_name: input.name,
      p_kind: input.kind,
      p_sort: current ? current.sort : endOf(list),
      p_active: input.active,
    }),
  );
}

export async function moveStation(v: Viewer | null, id: string, dir: -1 | 1): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  for (const { row, sort } of reorder(await stationsAt(a.by, a.outlet.id), id, dir)) {
    const r = await save('save_station', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_id: row.id,
      p_name: row.name,
      p_kind: row.kind,
      p_sort: sort,
      p_active: row.active,
    });
    if (!r.ok) return r;
  }
  return { ok: true };
}

// ---------------------------------------------------------------- categories

export interface CategoryInput {
  id: string | null;
  name: string;
  active: boolean;
}

export async function saveCategory(v: Viewer | null, input: CategoryInput): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const list = await categoriesAt(a.by, a.outlet.id);
  const current = input.id ? list.find((c) => c.id === input.id) : null;
  if (input.id && !current) return { ok: false, message: 'That category isn’t on this menu.' };
  return plain(
    await save('save_category', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_id: input.id,
      p_name: input.name,
      p_sort: current ? current.sort : endOf(list),
      p_active: input.active,
    }),
  );
}

export async function moveCategory(v: Viewer | null, id: string, dir: -1 | 1): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  for (const { row, sort } of reorder(await categoriesAt(a.by, a.outlet.id), id, dir)) {
    const r = await save('save_category', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_id: row.id,
      p_name: row.name,
      p_sort: sort,
      p_active: row.active,
    });
    if (!r.ok) return r;
  }
  return { ok: true };
}

// ---------------------------------------------------------------- dishes

export interface DishInput {
  id: string | null;
  categoryId: string;
  name: string;
  description: string;
  price: string;
  prepMinutes: string;
  stationId: string;
  diet: string;
  active: boolean;
}

/**
 * A new dish goes to the end of its category; a change keeps its place (or goes to the end of a category it moves to).
 * The photo: a new one replaces the old, `removePhoto` clears it, otherwise it stays as it is (save_dish changes only
 * the fields it is sent).
 */
export async function saveDish(
  v: Viewer | null,
  input: DishInput,
  photo: File | null,
  removePhoto: boolean,
): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  if (!input.categoryId) return { ok: false, message: 'Pick the dish’s category.' };
  let price: number;
  try {
    price = parseRupees(input.price);
  } catch {
    return { ok: false, message: `The price "${input.price}" is unclear. Type it like 320 or 1,250.` };
  }
  if (price <= 0) return { ok: false, message: 'Give the dish a price above zero.' };
  const prep = input.prepMinutes.trim() === '' ? NaN : Number(input.prepMinutes.trim());
  if (!Number.isInteger(prep) || prep < 0 || prep > 240)
    return { ok: false, message: 'The preparation time is a whole number of minutes, from 0 to 240.' };
  if (prep > 0 && !input.stationId) return { ok: false, message: 'Pick the station that prepares it.' };
  const diet = input.diet === 'veg' || input.diet === 'non_veg' || input.diet === 'egg' ? input.diet : null;

  const dishes = await dishesAt(a.by, a.outlet.id);
  const current = input.id ? dishes.find((d) => d.id === input.id) : null;
  if (input.id && !current) return { ok: false, message: 'That dish isn’t on this menu.' };
  const sort =
    current && current.category_id === input.categoryId
      ? current.sort
      : endOf(dishes.filter((d) => d.category_id === input.categoryId));

  let photoPath: string | null | undefined; // undefined: leave the photo as it is
  if (photo && photo.size) {
    const stored = await storePhoto(a.outlet.id, photo);
    if ('message' in stored) return { ok: false, message: stored.message };
    photoPath = stored.path;
  } else if (removePhoto) {
    photoPath = null;
  }
  const dish: Record<string, unknown> = {
    category_id: input.categoryId,
    name: input.name,
    description: input.description.trim() || null,
    price_kobo: price,
    prep_minutes: prep,
    station_id: prep > 0 ? input.stationId : null,
    diet,
    sort,
    active: input.active,
  };
  if (photoPath !== undefined) dish.photo_path = photoPath;
  return plain(await save('save_dish', { p_outlet: a.outlet.id, p_by: a.by, p_id: input.id, p_dish: dish }));
}

export async function moveDish(v: Viewer | null, id: string, dir: -1 | 1): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const dishes = await dishesAt(a.by, a.outlet.id);
  const dish = dishes.find((d) => d.id === id);
  if (!dish) return { ok: false, message: 'That dish isn’t on this menu.' };
  for (const { row, sort } of reorder(
    dishes.filter((d) => d.category_id === dish.category_id),
    id,
    dir,
  )) {
    const r = await save('save_dish', { p_outlet: a.outlet.id, p_by: a.by, p_id: row.id, p_dish: { sort } });
    if (!r.ok) return r;
  }
  return { ok: true };
}

/**
 * Sold out, or back on: the owner, the GM, or a cook at a floor outlet. Only a dish of the outlet on screen, whose gate
 * was just checked (the database checks the person against the dish's own outlet again).
 */
export async function setDishAvailable(v: Viewer | null, dishId: string, available: boolean): Promise<MenuResult> {
  if (!v?.outlet) return { ok: false, message: 'Sign in again.' };
  if (v.readOnly) return { ok: false, message: VIEWING_AS };
  if (!floorOn(v)) return { ok: false, message: NO_TABLES };
  if (!canManageMenu(v) && !canCook(v))
    return { ok: false, message: 'Only the owner, the GM or the kitchen marks a dish sold out.' };
  const notHere = { ok: false as const, message: 'That dish isn’t on this menu.' };
  if (!UUID.test(dishId)) return notHere;
  const [dish] = await select<{ id: string }>(
    { personId: v.signedIn.id },
    `dishes?select=id&id=eq.${dishId}&outlet_id=eq.${v.outlet.id}`,
  );
  if (!dish) return notHere;
  return plain(await save('set_dish_available', { p_dish: dishId, p_by: v.signedIn.id, p_available: available }));
}

// ---------------------------------------------------------------- the guest page and the invoice code

export interface GuestPageInput {
  guestOrdering: boolean;
  brandColour: string;
  invoiceCode: string;
}

/**
 * Whether guests order from their phones, the brand colour and logo of their menu, and the invoice code. The database
 * takes every field each time (an empty colour or logo clears it), so the logo is the one stored now unless a new one
 * came or `removeLogo` is set.
 */
export async function saveGuestPage(
  v: Viewer | null,
  input: GuestPageInput,
  logo: File | null,
  removeLogo: boolean,
): Promise<MenuResult> {
  const a = managing(v);
  if ('message' in a) return { ok: false, message: a.message };
  const colour = input.brandColour.trim().toLowerCase();
  if (colour && !/^#[0-9a-f]{6}$/.test(colour))
    return { ok: false, message: 'Give the brand colour as a hex code, like #1f6f4a.' };
  const code = input.invoiceCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(code))
    return { ok: false, message: 'The invoice code is 1 to 3 letters or digits, like LP.' };
  const current = await floorSettings(a.by, a.outlet.id);
  if (!current) return { ok: false, message: NO_TABLES };
  let logoPath = current.logo_path;
  if (logo && logo.size) {
    const stored = await storePhoto(a.outlet.id, logo);
    if ('message' in stored) return { ok: false, message: stored.message };
    logoPath = stored.path;
  } else if (removeLogo) {
    logoPath = null;
  }
  return plain(
    await save('save_floor_settings', {
      p_outlet: a.outlet.id,
      p_by: a.by,
      p_guest_ordering: input.guestOrdering,
      p_brand_colour: colour || null,
      p_logo_path: logoPath,
      p_invoice_code: code,
    }),
  );
}
