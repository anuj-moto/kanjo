import { DEFAULT_POLICY, type Policy } from './policy';

/** India Standard Time is UTC+05:30 all year (no daylight saving). */
export const IST_OFFSET_MS = 19_800_000;

export type DayState = 'open' | 'shift_closed' | 'locked' | 'final';
const ORDER: DayState[] = ['open', 'shift_closed', 'locked', 'final'];

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** An India wall-clock time ("2026-10-26T09:40" or "2026-10-26 09:40") as an instant. Handy in tests and replays. */
export function ist(wall: string): Date {
  return new Date(new Date(`${wall.replace(' ', 'T')}:00Z`).getTime() - IST_OFFSET_MS);
}

/** Entries before the cut-off hour belong to the previous business day (a 01:30 bill is still last night). */
export function businessDateFor(instant: Date, policy: Policy = DEFAULT_POLICY): string {
  const t = new Date(instant.getTime() + IST_OFFSET_MS);
  const date = t.toISOString().slice(0, 10);
  return t.getUTCHours() < policy.cutoffHour ? addDays(date, -1) : date;
}

/** The business day locks the next day at the lock hour, India time. */
export function lockInstant(businessDate: string, policy: Policy = DEFAULT_POLICY): Date {
  const next = addDays(businessDate, 1);
  return new Date(new Date(`${next}T00:00:00Z`).getTime() + policy.lockHour * 3600_000 - IST_OFFSET_MS);
}

export function acceptsEntries(
  businessDate: string, now: Date,
  opts: { state?: DayState; unlockedUntil?: Date | null } = {}, policy: Policy = DEFAULT_POLICY,
): boolean {
  if (opts.unlockedUntil && now < opts.unlockedUntil) return true;
  if (opts.state === 'locked' || opts.state === 'final') return false;
  return now < lockInstant(businessDate, policy);
}

/** Where a late entry goes: its own day while that day is open, otherwise today, linked back. */
export function routeEntry(belongsTo: string, now: Date, policy: Policy = DEFAULT_POLICY): { postTo: string; linkedTo?: string } {
  if (acceptsEntries(belongsTo, now, {}, policy)) return { postTo: belongsTo };
  return { postTo: businessDateFor(now, policy), linkedTo: belongsTo };
}

/** A day only moves forward. Reopening is not a state change; it is a logged, time-boxed unlock by the owner. */
export const canMove = (from: DayState, to: DayState): boolean => ORDER.indexOf(to) >= ORDER.indexOf(from);
