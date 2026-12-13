import { IST_OFFSET_MS, businessDateFor } from '@kanjo/core';

/** Today's business date in India time (IST), the calendar the memberships and the day lock use. Before 06:00 it is still yesterday. */
export const today = () => businessDateFor(new Date());

/** The date on an Indian wall calendar, which is what a supplier prints on a bill. IST is UTC+05:30 all year. */
export const calendarDate = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** A membership's access dates: its first and last day (business dates) and the minute it was switched off, if it was. */
export interface AccessDates {
  active_from: string;
  active_to: string | null;
  ended_at: string | null;
}

/**
 * The one access-dates rule: within its first and last day on the business date `on` (today by default), and not yet
 * switched off. A switch-off ends access at that minute, not at the end of the day.
 */
export const withinDates = (m: AccessDates, on: string = today(), now: Date = new Date()) =>
  m.active_from <= on &&
  (m.active_to === null || m.active_to >= on) &&
  (m.ended_at === null || Date.parse(m.ended_at) > now.getTime());
