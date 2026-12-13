// What kind of place an outlet is, and where to find it on a map. Shared by the forms and the screens.

export const OUTLET_KINDS = ['restaurant', 'bar', 'lounge', 'cafe'] as const;
export type OutletKind = (typeof OUTLET_KINDS)[number];
export const KIND_LABEL: Record<OutletKind, string> = {
  restaurant: 'Restaurant',
  bar: 'Bar',
  lounge: 'Lounge',
  cafe: 'Café',
};

/** A maps search for the address, opened in the phone's own maps app or the browser. */
export const mapsLink = (address: string | null, city: string | null) => {
  const q = [address, city].filter(Boolean).join(', ');
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
};
