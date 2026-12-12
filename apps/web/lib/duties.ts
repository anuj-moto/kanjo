/**
 * The duties a person can be given besides their role. Every staff member orders for the kitchen and receives deliveries
 * and bills (`STAFF_DUTIES`): those are part of being staff, not switched on one by one. A floor duty (`floor: true`)
 * belongs to table service, so it is offered only at an outlet that runs tables.
 */
export const DUTIES = [
  { key: 'receiving', label: 'Receives deliveries and bills', floor: false },
  { key: 'ordering', label: 'Orders for the kitchen', floor: false },
  { key: 'kitchen', label: 'Cooks at a station: kitchen or bar', floor: true },
  { key: 'service', label: 'Serves tables and takes payment', floor: true },
] as const;

export type Duty = (typeof DUTIES)[number]['key'];

/** What every staff member does, whatever else they are given. */
export const STAFF_DUTIES: readonly Duty[] = ['receiving', 'ordering'];

/** The line shown where a staff member's duties are chosen. */
export const STAFF_DUTIES_NOTE = 'Every staff member orders for the kitchen and receives deliveries and bills.';

/** A staff member's duties with the ones every staff member has. */
export const withStaffDuties = (duties: readonly string[]) => [...new Set([...STAFF_DUTIES, ...duties])];

/**
 * The duties an outlet of this kind lets the owner switch on: only the floor's, and only where the outlet runs tables
 * (`sales_source = 'tables'`). Ordering and receiving are not offered: every staff member has them.
 */
export const dutiesAt = (salesSource: string | null | undefined) =>
  DUTIES.filter((d) => !STAFF_DUTIES.includes(d.key) && (!d.floor || salesSource === 'tables'));
