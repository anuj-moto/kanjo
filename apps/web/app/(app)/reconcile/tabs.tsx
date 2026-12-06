import { NavTabs } from '@/components/ki/nav-tabs';

const TABS = [
  { href: '/reconcile', label: 'Overview' },
  { href: '/reconcile/bank', label: 'Bank' },
  { href: '/reconcile/statements', label: 'Statements' },
  { href: '/reconcile/month', label: 'Month' },
  { href: '/reconcile/parallel', label: 'Parallel run' },
];

/** The accountant's four places: settlements and controls, the bank, supplier statements, and the month. */
export function ReconcileTabs({ current }: { current: string }) {
  return <NavTabs label="Reconcile" items={TABS.map((t) => ({ ...t, current: t.href === current }))} />;
}
