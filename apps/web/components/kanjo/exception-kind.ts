// What stopped a bill, in a few words for a badge. The full reason is always shown beside it.
const KIND: Record<string, string> = {
  price: 'Price up',
  price_owner: 'Price up a lot',
  cash: 'More than the cash counter',
  no_order: 'No order, over limit',
  order: 'Off the order',
  arithmetic: 'Doesn’t add up',
  edited: 'Changed after reading',
  typed_differs: 'Total doesn’t match reading',
  reads_disagree: 'Readings differ',
  unreadable: 'Total unreadable',
  duplicate: 'Repeated invoice',
  possible_duplicate: 'Same amount, minutes apart',
  date: 'Date out of range',
  missing: 'Something missing',
  typed: 'Typed in, no photo',
};
export const kindLabel = (kind: string) => KIND[kind] ?? 'Stopped by a check';
