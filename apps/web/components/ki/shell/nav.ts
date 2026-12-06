import { canOrder, canReceive, canResolve, has, type Viewer } from '@/server/session';

export type IconKey =
  | 'home' | 'today' | 'exceptions' | 'orders' | 'order' | 'receive' | 'record' | 'requests' | 'payments' | 'books' | 'suppliers'
  | 'reconcile' | 'entries' | 'bills' | 'notifications' | 'close' | 'costs' | 'adjustments' | 'people' | 'limits' | 'activity' | 'insights' | 'outlet' | 'more';
export type NavGroup = 'day' | 'money' | 'books' | 'team';
export interface NavItem { href: string; label: string; icon: IconKey; group: NavGroup; badge?: number }
export interface NavSection { id: NavGroup; label: string; items: NavItem[] }

/** What each screen is for. The groups keep these names for every role; a role only sees the ones it has screens in. */
const GROUP_LABEL: Record<NavGroup, string> = { day: 'Day to day', money: 'Money', books: 'Books and reports', team: 'Team and settings' };
const GROUP_OF: Record<IconKey, NavGroup> = {
  home: 'day', today: 'day', exceptions: 'day', orders: 'day', order: 'day', receive: 'day', close: 'day', record: 'day', requests: 'day', bills: 'day', notifications: 'day', more: 'day',
  payments: 'money', costs: 'money', suppliers: 'money',
  insights: 'books', books: 'books', reconcile: 'books', entries: 'books', adjustments: 'books',
  people: 'team', activity: 'team', limits: 'team', outlet: 'team',
};

/**
 * Every screen this person's role may open, in the order their day uses them, each in the group of what it's for.
 * A phone shows at most five tabs; past that, the first four stay and the rest move under More, by group.
 * Notifications sit in the header on a phone and at the foot of the list on a wide screen.
 */
export function navFor(v: Viewer, badges: Partial<Record<IconKey, number>> = {}) {
  const all: NavItem[] = [];
  const add = (screen: Omit<NavItem, 'group'>) => {
    const item: NavItem = { ...screen, group: GROUP_OF[screen.icon] };
    all.push(badges[item.icon] ? { ...item, badge: badges[item.icon] } : item);
  };
  const isOwner = has(v, 'owner'), isGm = has(v, 'gm') && !isOwner, manager = has(v, 'gm', 'owner');

  if (manager) {
    add({ href: '/today', label: 'Today', icon: 'today' });
    if (canResolve(v)) add({ href: '/exceptions', label: isOwner ? 'Approvals' : 'Exceptions', icon: 'exceptions' });
    add({ href: '/orders', label: 'Orders', icon: 'orders' });
    if (isOwner) add({ href: '/payments', label: 'Payments', icon: 'payments' });
    if (isOwner) add({ href: '/insights', label: 'Insights', icon: 'insights' });
    add({ href: '/receive', label: 'Receive', icon: 'receive' });
    add({ href: '/close', label: 'Close the day', icon: 'close' });
    add({ href: '/record', label: 'Record', icon: 'record' });
    add({ href: '/requests', label: 'Requests', icon: 'requests' });
    if (isGm) add({ href: '/payments', label: 'Payments', icon: 'payments' });
    add({ href: '/costs', label: 'Costs', icon: 'costs' });
    add({ href: '/suppliers', label: 'Suppliers', icon: 'suppliers' });
    if (isOwner) {
      add({ href: '/ledgers', label: 'Books', icon: 'books' });
      add({ href: '/reconcile', label: 'Reconcile', icon: 'reconcile' });
    }
    add({ href: '/entries', label: 'Entries', icon: 'entries' });
    if (isOwner) add({ href: '/adjustments', label: 'Adjustments', icon: 'adjustments' });
    if (isOwner) {
      add({ href: '/people', label: 'People', icon: 'people' });
      add({ href: '/activity', label: 'Activity', icon: 'activity' });
      add({ href: '/limits', label: 'Limits', icon: 'limits' });
    }
    add({ href: '/outlet', label: 'Outlet details', icon: 'outlet' });
  } else if (has(v, 'accountant')) {
    add({ href: '/ledgers', label: 'Books', icon: 'books' });
    add({ href: '/suppliers', label: 'Suppliers', icon: 'suppliers' });
    add({ href: '/payments', label: 'Payments', icon: 'payments' });
    add({ href: '/reconcile', label: 'Reconcile', icon: 'reconcile' });
    add({ href: '/costs', label: 'Costs', icon: 'costs' });
    add({ href: '/adjustments', label: 'Adjustments', icon: 'adjustments' });
    add({ href: '/record', label: 'Record', icon: 'record' });
    add({ href: '/entries', label: 'Entries', icon: 'entries' });
    add({ href: '/orders', label: 'Orders', icon: 'orders' });
    add({ href: '/requests', label: 'Requests', icon: 'requests' });
    add({ href: '/limits', label: 'Limits', icon: 'limits' });
    add({ href: '/outlet', label: 'Outlet details', icon: 'outlet' });
  } else {
    add({ href: '/home', label: 'Home', icon: 'home' });
    if (canReceive(v)) add({ href: '/receive', label: 'Receive', icon: 'receive' });
    if (canOrder(v)) add({ href: '/order', label: 'Order', icon: 'order' });
    add({ href: '/record', label: 'Record', icon: 'record' });
    if (canReceive(v)) add({ href: '/bills', label: 'My bills', icon: 'bills' });
    add({ href: '/requests', label: 'Requests', icon: 'requests' });
  }
  const bell: NavItem = { href: '/notifications', label: 'Notifications', icon: 'notifications', group: 'day', ...(badges.notifications ? { badge: badges.notifications } : {}) };
  const split = all.length > 5 ? { tabs: all.slice(0, 4), more: all.slice(4) } : { tabs: all, more: [] };
  // Groups come in the order this role reaches for them: the group of its first screen leads, and so on.
  const order = [...new Set(all.map((i) => i.group))];
  const grouped = (items: NavItem[]): NavSection[] =>
    order.map((id) => ({ id, label: GROUP_LABEL[id], items: items.filter((i) => i.group === id) })).filter((g) => g.items.length);
  return { tabs: split.tabs, more: grouped(split.more), sections: grouped(all), find: grouped([...all, bell]), bell };
}

