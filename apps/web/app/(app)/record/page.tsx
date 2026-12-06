import { formatRupees } from '@ki/core';
import { select } from '@/server/db';
import { expectedDeliveries } from '@/server/orders';
import { activePolicy } from '@/server/policy';
import { calendarDate, canReceive, has, requireViewer, today } from '@/server/session';
import { PageHeader } from '@/components/ki/primitives';
import { NavTabs } from '@/components/ki/nav-tabs';
import { RequestForm } from './request-form';
import { CostForm } from './cost-form';
import { TypedBillForm } from './typed-bill-form';

/** Record a document: a bill typed from the paper, or a request. More kinds (the sales report) join as the phases land. */
export default async function Record({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const v = await requireViewer((v) => has(v, 'staff', 'gm', 'owner', 'accountant'));
  const tabs = [
    ...(canReceive(v) ? [{ key: 'bill', label: 'Purchase bill' }] : []),
    ...(has(v, 'staff', 'gm', 'owner') ? [{ key: 'request', label: 'Request' }] : []),
    ...(has(v, 'gm', 'owner', 'accountant') ? [{ key: 'expense', label: 'Expense' }] : []),
    ...(has(v, 'gm', 'owner') ? [{ key: 'sales', label: 'Sales report' }] : []),
  ];
  const asked = (await searchParams).type;
  const active = tabs.find((t) => t.key === asked && t.key !== 'sales')?.key ?? tabs[0]!.key;
  const manager = has(v, 'gm', 'owner');
  const sendsTo = has(v, 'owner') ? 'self' : has(v, 'gm') ? 'owner' : 'gm';

  let bill = null;
  if (active === 'bill') {
    const [suppliers, deliveries, policy] = await Promise.all([
      select<{ id: string; name: string }>({ personId: v.person.id }, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}&active=is.true&order=name`),
      expectedDeliveries(v.person.id, v.outlet.id),
      activePolicy(v.outlet.id),
    ]);
    const expected = deliveries.filter((d) => d.status === 'expected').map((d) => ({
      orderId: d.order_id, supplierId: d.supplier_id,
      label: `${d.supplierName}, ${d.standing ? 'standing order' : 'today’s order'}${d.priced ? `, ${formatRupees(d.total_kobo)}` : ''}`,
    }));
    bill = <TypedBillForm suppliers={suppliers} expected={expected} initialKey={crypto.randomUUID()} billDate={calendarDate()}
      reviewer={manager ? 'owner' : 'gm'} readOnly={v.readOnly} lineRounding={policy.lineRounding} />;
  }

  return (
    <div className="max-w-2xl">
      <PageHeader title="Record"
        subtitle={active === 'bill' ? 'Type a bill in from the paper when a photo can’t be taken. Photos stay the quicker way: Receive.'
          : active === 'expense' ? 'A cost that isn’t a supplier bill: diesel, repairs, salaries, rent. One line is enough.'
            : 'Ask for anything that isn’t a supplier order: gas, cleaning supplies, a repair.'} />
      <NavTabs label="What to record" items={tabs.map((t) => ({ href: t.key === 'sales' ? '/close' : `/record?type=${t.key}`, label: t.label, current: t.key === active }))} />
      {active === 'bill' ? bill : active === 'expense' ? <CostForm owner={has(v, 'owner')} readOnly={v.readOnly} />
        : <RequestForm sendsTo={sendsTo} today={today()} readOnly={v.readOnly} />}
    </div>
  );
}
