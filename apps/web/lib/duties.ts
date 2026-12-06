/**
 * The duties a person can be given besides their role. A floor duty (`floor: true`) belongs to table service, so it is
 * offered only at an outlet that runs tables.
 */
export const DUTIES = [
  { key: 'receiving', label: 'Receives deliveries and bills', floor: false },
  { key: 'ordering', label: 'Orders for the kitchen', floor: false },
  { key: 'kitchen', label: 'Cooks at a station: kitchen or bar', floor: true },
  { key: 'service', label: 'Serves tables and takes payment', floor: true },
] as const;

export type Duty = (typeof DUTIES)[number]['key'];

/** The duties an outlet of this kind offers: the floor's only where the outlet runs tables (`sales_source = 'tables'`). */
export const dutiesAt = (salesSource: string | null | undefined) => DUTIES.filter((d) => !d.floor || salesSource === 'tables');
