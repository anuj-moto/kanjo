import {
  ArrowUpRight,
  Banknote,
  Boxes,
  Percent,
  BookOpen,
  CreditCard,
  HandCoins,
  Landmark,
  RotateCcw,
  Scale,
  Truck,
  Undo2,
  UtensilsCrossed,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { EntryType } from '@kanjo/core';

export const ENTRY_ICON: Record<EntryType, LucideIcon> = {
  purchase: Truck,
  sales: UtensilsCrossed,
  cash_count: Banknote,
  cost: Wallet,
  payment: ArrowUpRight,
  settlement: CreditCard,
  credit_note: Undo2,
  advance: HandCoins,
  opening: BookOpen,
  adjustment: Scale,
  reversal: RotateCcw,
  banking: Landmark,
  stock_count: Boxes,
  input_gst: Percent,
};

/** The row says what it is with its icon and label, so the memo can lose the repeated prefix. */
export const entryTitle = (memo: string) => memo.replace(/^Purchase bill, /, '');
