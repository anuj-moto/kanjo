/** The duties a person can be given besides their role. */
export const DUTIES = [
  { key: 'receiving', label: 'Receives deliveries and bills' },
  { key: 'ordering', label: 'Orders for the kitchen' },
] as const;

export type Duty = (typeof DUTIES)[number]['key'];
