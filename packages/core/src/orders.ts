import { type Kobo, kobo, sum, times } from './money';
import { itemKey } from './reading';

/**
 * Orders: what the kitchen asks for, priced by code from the last approved price of each item. An approved order is
 * what tomorrow's bills are checked against; a standing order repeats every day until it is stopped.
 */

export interface OrderItem {
  item: string;
  qty: number;
}
export interface PricedLine extends OrderItem {
  unitPrice: Kobo | null;
  amount: Kobo | null;
}

/** Prices each line from the last approved price of the same item from this supplier. An item never bought has no price yet. */
export function priceOrder(
  items: readonly OrderItem[],
  lastPrices: ReadonlyMap<string, Kobo>,
): { lines: PricedLine[]; total: Kobo; complete: boolean } {
  const lines = items.map((i) => {
    const unitPrice = lastPrices.get(itemKey(i.item)) ?? null;
    return { ...i, unitPrice, amount: unitPrice === null ? null : times(unitPrice, i.qty) };
  });
  return {
    lines,
    total: sum(lines.map((l) => l.amount ?? kobo(0))),
    complete: lines.every((l) => l.amount !== null),
  };
}

/** Whether an approved order is expected on a date: its own date, or any later day while a standing order runs. */
export const expectedOn = (o: { forDate: string; standing: boolean; standingUntil: string | null }, date: string) =>
  o.forDate === date || (o.standing && o.forDate <= date && (o.standingUntil === null || o.standingUntil >= date));

const dayName = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  );

/** The message a person sends the supplier on WhatsApp. Quantities only: prices are the buyer's business. The outlet (or business) name, when given, says who is ordering. */
export function orderMessage(
  supplierName: string,
  forDate: string,
  items: readonly OrderItem[],
  standing = false,
  outletName?: string,
): string {
  return [
    `Hello ${supplierName}, ${outletName ? `${outletName} order` : 'order'} for ${standing ? `every day from ${dayName(forDate)}` : dayName(forDate)}:`,
    ...items.map((i) => `- ${i.item}: ${i.qty}`),
    'Please confirm. Thank you.',
  ].join('\n');
}

/**
 * Opens WhatsApp with the message filled in, straight to the supplier's chat when their number is known (otherwise the
 * person picks the chat). They press send themselves. No WhatsApp API.
 */
export const whatsappLink = (text: string, phone?: string | null) =>
  `https://wa.me/${(phone ?? '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
