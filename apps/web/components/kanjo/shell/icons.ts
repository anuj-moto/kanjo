import {
  Bell, BookOpen, CalendarCheck, ClipboardCheck, ClipboardList, Ellipsis, FilePlus2, House, LayoutDashboard, List, MessageSquareText, ReceiptText, Scale, ShieldAlert,
  Truck, Wallet, Banknote, Receipt, SlidersHorizontal, Users, Gauge, Activity, ChartLine, Store, HandPlatter, ChefHat, UtensilsCrossed, QrCode,
  ReceiptIndianRupee, HandCoins, type LucideIcon,
} from 'lucide-react';
import type { IconKey } from './nav';

// Icons are looked up by key on the client: a server component can't hand a component to a client one.
export const NAV_ICON: Record<IconKey, LucideIcon> = {
  home: House, today: LayoutDashboard, exceptions: ShieldAlert, orders: ClipboardCheck, order: ClipboardList, receive: ReceiptText, record: FilePlus2,
  requests: MessageSquareText, payments: Banknote, books: BookOpen, suppliers: Truck, reconcile: Scale, entries: List, bills: Wallet,
  notifications: Bell, close: CalendarCheck, costs: Receipt, adjustments: SlidersHorizontal, people: Users, limits: Gauge, activity: Activity, insights: ChartLine, outlet: Store, more: Ellipsis,
  floor: HandPlatter, station: ChefHat, menu: UtensilsCrossed, tables: QrCode, tableBills: ReceiptIndianRupee, spends: HandCoins,
};
