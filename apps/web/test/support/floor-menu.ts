import { serviceRpc, serviceSelect } from './rest';
import type { FloorWorld } from './world';

// A floor outlet's menu and tables, set up for a browser journey: through the database's own menu functions
// (save_category, save_dish, save_table) with the service key, as the owner (p_by), exactly what the owner's Menu and
// Tables screens call. The browser-test process never loads app server code, so it can't call the screens' actions;
// the scenario (test/scenarios/floor.test.ts) sets its menu up through those actions instead.

export type StationName = 'Kitchen' | 'Bar';
/** A dish as the owner types it: price in paise, minutes to prepare (0: nothing to prepare, no station). */
export interface DishSpec {
  category: string;
  name: string;
  price_kobo: number;
  prep_minutes: number;
  station: StationName | null;
  diet?: 'veg' | 'non_veg' | 'egg';
}
export interface FloorTable {
  id: string;
  label: string;
  token: string;
}
export interface FloorMenu {
  stations: Record<StationName, string>;
  /** Dish ids by name. */
  dishes: Record<string, string>;
  /** The tables by label, each with its QR code's token (read with the service key, as a printed QR code holds it). */
  tables: Record<string, FloorTable>;
}

/** The outlet's stations (Kitchen and Bar come with a floor outlet), categories, dishes and tables `1`…`tables`. */
export async function setUpFloor(w: FloorWorld, dishes: DishSpec[], tables: number): Promise<FloorMenu> {
  const by = w.people.owner.id;
  const stationRows = await serviceSelect<{ id: string; name: string }>(
    `stations?select=id,name&outlet_id=eq.${w.outlet}`,
  );
  const station = (n: StationName) => {
    const s = stationRows.find((r) => r.name === n);
    if (!s) throw new Error(`The floor outlet has no ${n} station`);
    return s.id;
  };
  const stations = { Kitchen: station('Kitchen'), Bar: station('Bar') };

  const categories = new Map<string, string>();
  for (const name of [...new Set(dishes.map((d) => d.category))]) {
    const r = await serviceRpc<{ id: string }>('save_category', {
      p_outlet: w.outlet,
      p_by: by,
      p_id: null,
      p_name: name,
      p_sort: categories.size + 1,
      p_active: true,
    });
    categories.set(name, r.id);
  }
  const ids: Record<string, string> = {};
  for (const [i, d] of dishes.entries()) {
    const r = await serviceRpc<{ id: string }>('save_dish', {
      p_outlet: w.outlet,
      p_by: by,
      p_id: null,
      p_dish: {
        category_id: categories.get(d.category),
        name: d.name,
        description: null,
        price_kobo: d.price_kobo,
        prep_minutes: d.prep_minutes,
        station_id: d.station ? stations[d.station] : null,
        diet: d.diet ?? 'veg',
        sort: i + 1,
        active: true,
      },
    });
    ids[d.name] = r.id;
  }
  for (let n = 1; n <= tables; n++) {
    await serviceRpc('save_table', {
      p_outlet: w.outlet,
      p_by: by,
      p_id: null,
      p_label: String(n),
      p_seats: 4,
      p_sort: n,
      p_active: true,
    });
  }
  const rows = await serviceSelect<FloorTable>(`dining_tables?select=id,label,token&outlet_id=eq.${w.outlet}`);
  return { stations, dishes: ids, tables: Object.fromEntries(rows.map((t) => [t.label, t])) };
}

/** A table code no table has: the right shape (22 base64url characters), so only the database can say it's unknown. */
export const unknownTableCode = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from({ length: 22 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
};
