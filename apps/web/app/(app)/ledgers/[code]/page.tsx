import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ACCOUNTS, ENTRY_TYPE_NAMES, addDays, type AccountCode, type EntryType } from '@kanjo/core';
import { rpc, rpcAll, select } from '@/server/db';
import { today } from '@/server/dates';
import { has, requireViewer } from '@/server/session';
import { entriesHref } from '@/lib/links';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { PageHeader } from '@/components/kanjo/primitives';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DateField } from '@/components/kanjo/date-field';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
interface Line {
  entry_id: number;
  business_date: string;
  entry_type: EntryType;
  memo: string;
  linked_business_date: string | null;
  supplier_id: string | null;
  debit_kobo: number;
  credit_kobo: number;
}

/** One account: its balance when the period opens, every line in it with the running balance, and where it closes. */
export default async function Account({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const { code } = await params;
  if (!(code in ACCOUNTS)) notFound();
  const account = ACCOUNTS[code as AccountCode];
  const q = await searchParams;
  const day = today();
  const from = q.from && DATE.test(q.from) ? q.from : `${day.slice(0, 7)}-01`;
  const to = q.to && DATE.test(q.to) ? q.to : day;
  const [opening, lines, sups] = await Promise.all([
    rpc<number>('service', 'account_balance', {
      p_outlet: v.outlet.id,
      p_account: code,
      p_through: addDays(from, -1),
      p_supplier: null,
    }),
    rpcAll<Line>('service', 'account_lines', { p_outlet: v.outlet.id, p_account: code, p_from: from, p_to: to }),
    select<{ id: string; name: string }>(
      { personId: v.person.id },
      `suppliers?select=id,name&outlet_id=eq.${v.outlet.id}`,
    ),
  ]);
  const suppliers = new Map(sups.map((s) => [s.id, s.name]));
  // Shown the way the account normally runs: assets and costs as debits, the rest as credits.
  const debitNormal = ['asset', 'expense', 'cost_of_sales', 'contra_revenue'].includes(account.kind);
  const shown = (net: number) => (debitNormal ? net : -net);
  // The balance after each line: the opening plus every line up to and including it.
  const rows: (Line & { balance: number })[] = [];
  for (const l of lines) rows.push({ ...l, balance: (rows.at(-1)?.balance ?? opening) + l.debit_kobo - l.credit_kobo });
  const closing = rows.at(-1)?.balance ?? opening;
  const debits = lines.reduce((t, l) => t + l.debit_kobo, 0),
    credits = lines.reduce((t, l) => t + l.credit_kobo, 0);

  return (
    <>
      <PageHeader wide back={{ href: '/ledgers', label: 'Trial balance' }} title={`${code} ${account.name}`} />
      <form method="get" className="mb-5 flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="a-from" className="font-semibold">
            From
          </Label>
          <DateField
            id="a-from"
            name="from"
            className="mt-2"
            defaultValue={from ?? ''}
            clearable
            placeholder="Any day"
          />
        </div>
        <div>
          <Label htmlFor="a-to" className="font-semibold">
            To
          </Label>
          <DateField id="a-to" name="to" className="mt-2" defaultValue={to ?? ''} clearable placeholder="Any day" />
        </div>
        <Button type="submit">Show</Button>
        <Link
          className="ml-auto self-center text-sm font-semibold text-brand"
          href={entriesHref({ account: code, from, to })}
        >
          As entries
        </Link>
      </form>
      <Card className="gap-0 overflow-hidden py-0">
        <Table className="text-[0.9375rem]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="px-4">Day</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="text-right">Debit</TableHead>
              <TableHead className="text-right">Credit</TableHead>
              <TableHead className="px-4 text-right">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="hover:bg-transparent">
              <TableCell className="px-4 py-3 text-muted-foreground">{longDate(from)}</TableCell>
              <TableCell className="py-3 font-medium" colSpan={3}>
                Opening balance
              </TableCell>
              <TableCell className="px-4 py-3 text-right">
                <Money kobo={shown(opening)} />
              </TableCell>
            </TableRow>
            {rows.map((l, i) => (
              <TableRow key={`${l.entry_id}-${i}`}>
                <TableCell className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground">
                  {longDate(l.business_date)}
                </TableCell>
                <TableCell className="py-3 whitespace-normal">
                  <Link className="font-medium hover:underline" href={entriesHref({ entry: l.entry_id })}>
                    {l.memo}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    {ENTRY_TYPE_NAMES[l.entry_type] ?? l.entry_type}, entry {l.entry_id}
                    {l.supplier_id ? `, ${suppliers.get(l.supplier_id) ?? 'supplier'}` : ''}
                    {l.linked_business_date ? `, for ${longDate(l.linked_business_date)}` : ''}
                  </div>
                </TableCell>
                <TableCell className="py-3 text-right align-top">
                  {l.debit_kobo ? <Money kobo={l.debit_kobo} /> : null}
                </TableCell>
                <TableCell className="py-3 text-right align-top">
                  {l.credit_kobo ? <Money kobo={l.credit_kobo} /> : null}
                </TableCell>
                <TableCell className="px-4 py-3 text-right align-top">
                  <Money kobo={shown(l.balance)} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter className="bg-transparent">
            <TableRow className="font-semibold hover:bg-transparent">
              <TableCell className="px-4 py-3.5 text-muted-foreground">{longDate(to)}</TableCell>
              <TableCell className="py-3.5">Closing balance</TableCell>
              <TableCell className="py-3.5 text-right">
                <Money kobo={debits} />
              </TableCell>
              <TableCell className="py-3.5 text-right">
                <Money kobo={credits} />
              </TableCell>
              <TableCell className="px-4 py-3.5 text-right">
                <span className="inline-block py-1 total-rule">
                  <Money kobo={shown(closing)} />
                </span>
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Card>
      <p className="mt-2 text-sm text-muted-foreground">
        {rows.length ? `${rows.length} ${rows.length === 1 ? 'line' : 'lines'}.` : 'No lines in this period.'} Balances
        are shown as {debitNormal ? 'debits' : 'credits'}, the way this account runs; a minus means the other side.
      </p>
    </>
  );
}
