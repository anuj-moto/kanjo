import Link from 'next/link';
import { BookOpen } from 'lucide-react';
import { accountHref } from '@/lib/links';
import { trialBalance } from '../../../server/books';
import { has, requireViewer } from '../../../server/session';
import { Money } from '@/components/kanjo/money';
import { EmptyState, PageHeader } from '@/components/kanjo/primitives';
import { Status } from '@/components/kanjo/status';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export default async function Ledgers() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const rows = await trialBalance({ personId: v.person.id }, v.outlet.id);
  // Each account shows its balance on the side it falls: debit balances left, credit balances right.
  const shown = rows.map((r) => ({ ...r, net: r.debit_kobo - r.credit_kobo })).filter((r) => r.net !== 0);
  const debits = shown.reduce((t, r) => t + Math.max(r.net, 0), 0);
  const credits = shown.reduce((t, r) => t + Math.max(-r.net, 0), 0);

  return (
    <>
      <PageHeader
        wide
        title="Trial balance"
        subtitle={
          debits === credits ? (
            <Status tone="ok">Debits equal credits</Status>
          ) : (
            <Status tone="stop">
              Out of balance by <Money kobo={debits - credits} />
            </Status>
          )
        }
      />
      {shown.length === 0 ? (
        <EmptyState icon={BookOpen}>No balances yet.</EmptyState>
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          {/* A phone shows one balance per account, marked Dr or Cr, so the names have room; wider screens show both columns. */}
          <Table className="text-[0.9375rem] sm:text-base">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="px-4">Account</TableHead>
                <TableHead className="px-4 text-right sm:hidden">Balance</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Debit</TableHead>
                <TableHead className="hidden px-4 text-right sm:table-cell">Credit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.account_code}>
                  <TableCell className="px-4 py-3 whitespace-normal">
                    <Link href={accountHref(r.account_code)} className="hover:underline">
                      <span className="block text-xs text-muted-foreground figures sm:mr-2 sm:inline sm:text-sm">
                        {r.account_code}
                      </span>
                      {r.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-right align-bottom sm:hidden">
                    <Money kobo={Math.abs(r.net)} />
                    <span className="ml-1.5 inline-block w-5 text-left text-xs font-medium text-muted-foreground">
                      {r.net > 0 ? 'Dr' : 'Cr'}
                    </span>
                  </TableCell>
                  <TableCell className="hidden py-3 text-right sm:table-cell">
                    {r.net > 0 ? <Money kobo={r.net} /> : null}
                  </TableCell>
                  <TableCell className="hidden px-4 py-3 text-right sm:table-cell">
                    {r.net < 0 ? <Money kobo={-r.net} /> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter className="bg-transparent">
              <TableRow className="font-semibold hover:bg-transparent">
                <TableCell className="px-4 py-3.5 align-top">Totals</TableCell>
                <TableCell className="space-y-2 px-4 py-3.5 text-right sm:hidden">
                  {[
                    ['Dr', debits],
                    ['Cr', credits],
                  ].map(([side, k]) => (
                    <span key={side} className="block">
                      <span className="inline-block py-1 total-rule">
                        <Money kobo={k as number} />
                      </span>
                      <span className="ml-1.5 inline-block w-5 text-left text-xs font-medium text-muted-foreground">
                        {side}
                      </span>
                    </span>
                  ))}
                </TableCell>
                <TableCell className="hidden py-3.5 text-right sm:table-cell">
                  <span className="inline-block py-1 total-rule">
                    <Money kobo={debits} />
                  </span>
                </TableCell>
                <TableCell className="hidden px-4 py-3.5 text-right sm:table-cell">
                  <span className="inline-block py-1 total-rule">
                    <Money kobo={credits} />
                  </span>
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </Card>
      )}
    </>
  );
}
