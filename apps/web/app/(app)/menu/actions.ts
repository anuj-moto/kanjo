'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer } from '@/server/session';
import {
  type CategoryInput,
  type MenuResult,
  type StationInput,
  moveCategory,
  moveDish,
  moveStation,
  saveCategory,
  saveDish,
  saveGuestPage,
  saveStation,
  setDishAvailable,
} from '@/server/menu';

// The menu screen's changes. Each one checks who is asking in server/menu.ts (the owner or the GM of a floor outlet,
// as themselves; a cook may also mark a dish sold out) before the database checks again.

async function viewer() {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  return v;
}
const done = (r: MenuResult) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};
const text = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const file = (fd: FormData, k: string) => {
  const f = fd.get(k);
  return f instanceof File && f.size ? f : null;
};
const dir = (d: number): -1 | 1 => (Number(d) < 0 ? -1 : 1);

export async function saveStationAction(input: StationInput): Promise<MenuResult> {
  return done(
    await saveStation(await viewer(), {
      id: input?.id ? String(input.id) : null,
      name: String(input?.name ?? ''),
      kind: String(input?.kind ?? ''),
      active: input?.active === true,
    }),
  );
}
export async function moveStationAction(id: string, d: number): Promise<MenuResult> {
  return done(await moveStation(await viewer(), String(id), dir(d)));
}

export async function saveCategoryAction(input: CategoryInput): Promise<MenuResult> {
  return done(
    await saveCategory(await viewer(), {
      id: input?.id ? String(input.id) : null,
      name: String(input?.name ?? ''),
      active: input?.active === true,
    }),
  );
}
export async function moveCategoryAction(id: string, d: number): Promise<MenuResult> {
  return done(await moveCategory(await viewer(), String(id), dir(d)));
}

/** A dish, sent as a form so its photo (shrunk on the phone first) travels with it. */
export async function saveDishAction(fd: FormData): Promise<MenuResult> {
  return done(
    await saveDish(
      await viewer(),
      {
        id: text(fd, 'id') || null,
        categoryId: text(fd, 'categoryId'),
        name: text(fd, 'name'),
        description: text(fd, 'description'),
        price: text(fd, 'price'),
        prepMinutes: text(fd, 'prepMinutes'),
        stationId: text(fd, 'stationId'),
        diet: text(fd, 'diet'),
        active: text(fd, 'active') === 'yes',
      },
      file(fd, 'photo'),
      text(fd, 'removePhoto') === 'yes',
    ),
  );
}
export async function moveDishAction(id: string, d: number): Promise<MenuResult> {
  return done(await moveDish(await viewer(), String(id), dir(d)));
}
export async function setAvailableAction(id: string, available: boolean): Promise<MenuResult> {
  return done(await setDishAvailable(await viewer(), String(id), available === true));
}

/** The guest page and the invoice code, sent as a form so a new logo travels with it. */
export async function saveGuestPageAction(fd: FormData): Promise<MenuResult> {
  return done(
    await saveGuestPage(
      await viewer(),
      {
        guestOrdering: text(fd, 'guestOrdering') === 'yes',
        brandColour: text(fd, 'brandColour'),
        invoiceCode: text(fd, 'invoiceCode'),
      },
      file(fd, 'logo'),
      text(fd, 'removeLogo') === 'yes',
    ),
  );
}
