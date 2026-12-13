import { parseRupees, type LineStatus } from '@kanjo/core';

// The floor's small shared pieces, for the server and the screens alike (no JSX, no server code): order lines grouped
// the way a screen shows them, a table's name, an amount as typed, and a fresh idempotency key.

/** One unit of a dish on an order, as the database keeps it (one line per unit). */
export interface UnitLine {
  id: number;
  name: string;
  price_kobo: number;
  note: string | null;
  status: LineStatus;
}

/** Identical units shown together: "3 × Butter naan". `ids` are the units' lines, so an action can pick one or all. */
export interface LineGroup {
  key: string;
  name: string;
  note: string | null;
  status: LineStatus;
  price_kobo: number;
  ids: number[];
}

/**
 * Lines grouped by dish, price, note and status, in the order each group first appears. Each group's amount, where a
 * screen shows one, is the sum of its own units' copied prices; every total of the bill comes from the database.
 */
export function groupLines(lines: readonly UnitLine[]): LineGroup[] {
  const groups = new Map<string, LineGroup>();
  for (const l of lines) {
    const key = JSON.stringify([l.name, l.price_kobo, l.note ?? '', l.status]);
    const g = groups.get(key);
    if (g) g.ids.push(l.id);
    else groups.set(key, { key, name: l.name, note: l.note, status: l.status, price_kobo: l.price_kobo, ids: [l.id] });
  }
  return [...groups.values()];
}

/** A table as people say it: "Table 7" for a number, the label itself otherwise ("Patio 2"). */
export const tableName = (label: string) => (/^\d+$/.test(label.trim()) ? `Table ${label.trim()}` : label);

/** Something waiting for someone, for the floor's alerts. A new key alerts once at once; while any wait, the alert repeats. */
export interface AlertItem {
  key: string;
  text: string;
}

/** What the floor's alerts are made from: the Floor board has all of it, and Take an order reads the same. */
export interface AlertSource {
  orders: readonly { id: number; tableLabel: string }[];
  ready: readonly { tableLabel: string; ids: readonly number[] }[];
  bills: readonly { visitId: string; tableLabel: string; at: string }[];
  voids: readonly { id: number; tableLabel: string }[];
  discounts: readonly { id: number; tableLabel: string; needsOwner: boolean }[];
  manager: boolean;
  owner: boolean;
}

/**
 * The alerts of a floor screen: a new order, food ready (each dish once), the bill asked for and, for the GM and the owner,
 * a void or a discount to approve (a GM isn't alerted to a discount over the limit: the owner approves it).
 */
export function floorAlertItems(d: AlertSource): AlertItem[] {
  return [
    ...d.orders.map((o) => ({ key: `order:${o.id}`, text: `New order at ${tableName(o.tableLabel)}` })),
    ...d.ready.flatMap((r) =>
      r.ids.map((id) => ({ key: `ready:${id}`, text: `Food ready for ${tableName(r.tableLabel)}` })),
    ),
    ...d.bills.map((b) => ({
      key: `bill:${b.visitId}:${b.at}`,
      text: `${tableName(b.tableLabel)} asked for the bill`,
    })),
    ...(d.manager
      ? d.voids.map((x) => ({ key: `void:${x.id}`, text: `Void to approve at ${tableName(x.tableLabel)}` }))
      : []),
    ...(d.manager
      ? d.discounts
          .filter((x) => d.owner || !x.needsOwner)
          .map((x) => ({ key: `discount:${x.id}`, text: `Discount to approve at ${tableName(x.tableLabel)}` }))
      : []),
  ];
}

/** An amount typed in rupees ("450", "1,200.50") in paise; null when empty or unclear. */
export function paise(text: string): number | null {
  if (!text.trim()) return null;
  try {
    return parseRupees(text);
  } catch {
    return null;
  }
}

/** A fresh idempotency key: the same order or payment sent twice is saved once. */
export function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Whole minutes from one instant to another, never negative. */
export const minutesBetween = (from: string | number, to: number) =>
  Math.max(0, Math.floor((to - new Date(from).getTime()) / 60_000));

/** "just now", "4 min", "1 h 5 min". */
export function sinceText(minutes: number): string {
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "just now", "4 min ago". */
export const agoText = (minutes: number) => (minutes < 1 ? 'just now' : `${sinceText(minutes)} ago`);
