
import { BookOpen } from 'lucide-react';
import { entries, personNames } from '../../../server/books';
import { select } from '../../../server/db';
import { has, requireViewer } from '../../../server/session';
import { longDate } from '@/components/ki/format';
import { EmptyState, PageHeader, Section } from '@/components/ki/primitives';
import { EntryList } from '@/components/ki/entries/entry-list';

export default async function Entries() {
  const v = await requireViewer();
  const who = { personId: v.person.id };
  const [es, sups] = await Promise.all([
    entries(who, v.outlet.id),
    select<{ id: string; name: string }>(who, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`),
  ]);
  const names = await personNames(es.map((e) => e.posted_by));
  const suppliers = new Map(sups.map((s) => [s.id, s.name]));

  // The database decides what each role sees; this line only says so in words.
  const scope = has(v, 'owner', 'accountant') ? 'Every entry at this outlet.'
    : has(v, 'gm') ? 'Purchases, sales days and cash counts at this outlet. Costs, payments and settlements stay with the owner and the accountant.'
    : 'The bills you posted. Nobody else’s entries, and no balances.';
  const days = [...new Set(es.map((e) => e.business_date))];

  return (
    <>
      <PageHeader title={has(v, 'gm', 'owner', 'accountant') ? 'Entries' : 'My entries'} subtitle={scope} />
      {es.length === 0 ? <EmptyState icon={BookOpen} title="Nothing posted yet">No entries yet.</EmptyState> : days.map((d) => (
        <Section key={d} title={longDate(d)}>
          <EntryList entries={es.filter((e) => e.business_date === d)} names={names} suppliers={suppliers} />
        </Section>
      ))}
    </>
  );
}
