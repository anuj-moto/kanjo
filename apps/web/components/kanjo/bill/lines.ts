import { parseRupees } from '@kanjo/core';

// Bill lines as typed, and the rules a line must meet before it is sent. No JSX, so the step logic can be tested alone.

export interface LineInput {
  item: string;
  qty: string;
  unitPrice: string;
  amount: string;
}

export const blankLine = (): LineInput => ({ item: '', qty: '', unitPrice: '', amount: '' });
export const usedLines = (lines: LineInput[]) =>
  lines.filter((l) => [l.item, l.qty, l.unitPrice, l.amount].some((x) => x.trim()));
export function kobo(text: string): number | null {
  if (!text.trim()) return null;
  try {
    return parseRupees(text);
  } catch {
    return null;
  }
}
/** The same rules the server applies to a line, said before the bill is sent. */
export function lineIssue(l: LineInput): string | null {
  if (![l.item, l.qty, l.unitPrice, l.amount].some((x) => x.trim())) return null;
  if (!l.item.trim()) return 'Say what the item is.';
  if (!/^\d+(\.\d{1,3})?$/.test(l.qty.trim()) || Number(l.qty) <= 0)
    return 'The quantity is unclear. Use a number like 12 or 4.5.';
  if (kobo(l.unitPrice) === null) return 'The price is unclear. Type it as printed, like 8,500.';
  if (kobo(l.amount) === null) return 'The amount is unclear. Type it as printed, like 85,000.';
  return null;
}
export const linesTotal = (lines: LineInput[]) => usedLines(lines).reduce((t, l) => t + (kobo(l.amount) ?? 0), 0);
