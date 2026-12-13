import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import { BookOpen, X } from 'lucide-react';
import { ACCOUNTS, ENTRY_TYPE_NAMES, type AccountCode, type EntryType } from '@kanjo/core';
import { entries, personNames } from '../../../server/books';
import { select } from '../../../server/db';
import { has, requireViewer } from '../../../server/session';
import { longDate } from '@/components/kanjo/format';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { EntryList } from '@/components/kanjo/entries/entry-list';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { accountHref } from '@/lib/links';
import type { ComboOption } from '@/components/kanjo/combobox';
import { FilterPick } from './filter-pick';
import { DateField } from '@/components/kanjo/date-field';

const LIMIT = 300;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The chart of accounts in the order an accountant reads it, under the headings of its kinds. */
const KIND_GROUP: Record<string, string> = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Owner’s equity',
  revenue: 'Income',
  contra_revenue: 'Income',
  cost_of_sales: 'Cost of sales',
  expense: 'Running costs',
};
const accountOptions: ComboOption[] = [
  { value: '', label: 'Any account' },
  ...Object.entries(ACCOUNTS).map(([code, a]) => ({
    value: code,
    label: a.name,
    hint: code,
    group: KIND_GROUP[a.kind] ?? 'Other',
  })),
];
const kindOptions: ComboOption[] = [
  { value: '', label: 'Any kind' },
  ...Object.entries(ENTRY_TYPE_NAMES).map(([k, n]) => ({ value: k, label: n })),
];

type Search = { account?: string; from?: string; to?: string; type?: string; entry?: string };

/**
 * Every entry the reader may see, newest first, by day. Filtered by account, period and kind, so any figure can open
 * the entries behind it; ?entry= opens one.
 */
export default async function Entries({ searchParams }: { searchParams: Promise<Search> }) {
  const v = await requireViewer();
  const who = { personId: v.person.id };
  const q = await searchParams;
  const accounts = (q.account ?? '').split(',').filter((a) => a in ACCOUNTS);
  const from = q.from && DATE.test(q.from) ? q.from : undefined,
    to = q.to && DATE.test(q.to) ? q.to : undefined;
  const type = q.type && q.type in ENTRY_TYPE_NAMES ? (q.type as EntryType) : undefined;
  const entry = q.entry && /^\d+$/.test(q.entry) ? Number(q.entry) : undefined;
  const filtered = !!(accounts.length || from || to || type || entry);
  const books = has(v, 'owner', 'accountant');

  const [es, sups] = await Promise.all([
    entries(who, v.outlet.id, { accounts, from, to, type, entry, limit: LIMIT }),
    select<{ id: string; name: string }>(who, `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`),
  ]);
  const names = await personNames(es.map((e) => e.posted_by));
  const suppliers = new Map(sups.map((s) => [s.id, s.name]));
  const days = [...new Set(es.map((e) => e.business_date))];
  const what = [
    accounts.length ? accounts.map((a) => ACCOUNTS[a as AccountCode].name).join(' or ') : '',
    type ? ENTRY_TYPE_NAMES[type] : '',
    from && to
      ? from === to
        ? longDate(from)
        : `${longDate(from)} to ${longDate(to)}`
      : from
        ? `from ${longDate(from)}`
        : to
          ? `to ${longDate(to)}`
          : '',
    entry ? `entry ${entry}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <>
      <PageHeader title={has(v, 'gm', 'owner', 'accountant') ? 'Entries' : 'My entries'} />
      {!entry ? (
        <form method="get" className="mb-5 grid gap-3 rounded-2xl bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label htmlFor="f-account" className="font-semibold">
              Account
            </Label>
            <FilterPick
              id="f-account"
              name="account"
              initial={accounts.join(',')}
              options={
                accounts.length > 1
                  ? [
                      accountOptions[0]!,
                      {
                        value: accounts.join(','),
                        label: accounts.map((a) => ACCOUNTS[a as AccountCode].name).join(' or '),
                      },
                      ...accountOptions.slice(1),
                    ]
                  : accountOptions
              }
              placeholder="Any account"
              searchPlaceholder="Search accounts…"
              title="Account"
            />
          </div>
          <div>
            <Label htmlFor="f-type" className="font-semibold">
              Kind
            </Label>
            <FilterPick
              id="f-type"
              name="type"
              initial={type ?? ''}
              options={kindOptions}
              placeholder="Any kind"
              searchPlaceholder="Search kinds…"
              title="Kind"
            />
          </div>
          <div>
            <Label htmlFor="f-from" className="font-semibold">
              From
            </Label>
            <DateField
              id="f-from"
              name="from"
              className="mt-2"
              defaultValue={from ?? ''}
              clearable
              placeholder="Any day"
            />
          </div>
          <div>
            <Label htmlFor="f-to" className="font-semibold">
              To
            </Label>
            <DateField id="f-to" name="to" className="mt-2" defaultValue={to ?? ''} clearable placeholder="Any day" />
          </div>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
            <Button type="submit">Show</Button>
            {filtered ? (
              <Button asChild variant="ghost">
                <Link href="/entries">
                  <X aria-hidden />
                  Clear
                </Link>
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      {filtered ? (
        <p className="mb-4 text-sm text-muted-foreground">
          {es.length === LIMIT
            ? `The latest ${LIMIT} entries`
            : `${es.length} ${es.length === 1 ? 'entry' : 'entries'}`}
          {what ? `: ${what}` : ''}.
          {books && accounts.length === 1 ? (
            <>
              {' '}
              <Link className="font-semibold text-brand" href={accountHref(accounts[0]!, { from, to })}>
                The account’s page
              </Link>
            </>
          ) : null}
          {entry ? (
            <>
              {' '}
              <Link className="font-semibold text-brand" href="/entries">
                All entries
              </Link>
            </>
          ) : null}
        </p>
      ) : es.length === LIMIT ? (
        <p className="mb-4 text-sm text-muted-foreground">
          The latest {LIMIT} entries. Pick dates to see earlier ones.
        </p>
      ) : null}
      {es.length === 0 ? (
        <EmptyState icon={BookOpen} title={filtered ? 'No entries match' : 'Nothing posted yet'}>
          {filtered ? 'Try a wider period or another account.' : 'No entries yet.'}
        </EmptyState>
      ) : (
        <Fold as="div" show={5} noun={['day', 'days']} defaultOpen={!!entry}>
          {days.map((d) => (
            <Section key={d} title={longDate(d)}>
              <EntryList
                entries={es.filter((e) => e.business_date === d)}
                names={names}
                suppliers={suppliers}
                open={entry}
              />
            </Section>
          ))}
        </Fold>
      )}
    </>
  );
}
