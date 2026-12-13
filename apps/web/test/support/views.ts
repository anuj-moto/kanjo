import { waiting } from '../../server/waiting';
import { notices } from '../../server/notifications';
import { today as businessToday } from '../../server/dates';
import type { RoleKey, World } from './world';

// What each person's screens would show, read the same way the screens read it (as that person, so the database's
// row-level security decides).

/** The Today screen's "waiting" figures for one person, with the same flags the app layout passes. */
export function waitingFor(w: World, role: RoleKey) {
  const isOwner = role === 'owner';
  const manager = role === 'owner' || role === 'gm';
  const books = role === 'owner' || role === 'accountant';
  return waiting(w.people[role].id, w.outlet, isOwner, manager, books);
}

/** The notifications this person has at the world's outlet, newest first. */
export const noticesOf = (w: World, role: RoleKey) => notices(w.people[role].id, w.outlet);

/** Whether this person was told something whose title or body matches. */
export async function told(w: World, role: RoleKey, pattern: RegExp) {
  return (await noticesOf(w, role)).some((n) => pattern.test(`${n.title} ${n.body ?? ''}`));
}

/** Today's business date in India (the day turns at 06:00 IST). */
export const today = () => businessToday();
export const plusDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
