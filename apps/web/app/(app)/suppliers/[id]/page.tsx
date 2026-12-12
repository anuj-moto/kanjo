import { Receipt } from 'lucide-react';
import { notFound } from 'next/navigation';

import { supplierLedger } from '../../../../server/books';
import { has, requireViewer } from '../../../../server/session';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, PageHeader } from '@/components/kanjo/primitives';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export default async function SupplierLedger({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { supplier, rows } = await supplierLedger({ personId: v.person.id }, id);
  if (!supplier || supplier.outlet_id !== v.outlet.id) notFound();
  const balance = rows.at(-1)?.balance ?? 0;

  return (
    <>
      <PageHeader wide back={{ href: '/suppliers', label: 'Suppliers' }} title={supplier.name} />
      {rows.length === 0 ? (
        <EmptyState icon={Receipt}>Nothing on this supplier&apos;s account yet.</EmptyState>
      ) : (
        <>
          <Card className="gap-0 overflow-hidden py-0 sm:hidden">
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.id} className="flex items-baseline justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div>{r.journal_entries.memo}</div>
                    <div className="text-sm text-muted-foreground">
                      {longDate(r.journal_entries.business_date)}, {r.credit_kobo ? 'billed' : 'paid'}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <Money kobo={r.credit_kobo || r.debit_kobo} />
                    <div className="text-sm text-muted-foreground">
                      owed <Money kobo={r.balance} />
                    </div>
                  </div>
                </li>
              ))}
              <li className="flex items-baseline justify-between px-4 py-3.5 font-semibold">
                <span>Owed now</span>
                <span className="inline-block py-1 total-rule">
                  <Money kobo={balance} />
                </span>
              </li>
            </ul>
          </Card>
          <Card className="hidden gap-0 overflow-hidden py-0 sm:flex">
            <Table className="text-[0.9375rem]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="px-4">Day</TableHead>
                  <TableHead>What</TableHead>
                  <TableHead className="text-right">Billed</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="px-4 text-right">Owed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="px-4 py-3">{longDate(r.journal_entries.business_date)}</TableCell>
                    <TableCell className="py-3 pr-3 whitespace-normal">{r.journal_entries.memo}</TableCell>
                    <TableCell className="py-3 text-right">
                      {r.credit_kobo ? <Money kobo={r.credit_kobo} /> : null}
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      {r.debit_kobo ? <Money kobo={r.debit_kobo} /> : null}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">
                      <Money kobo={r.balance} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter className="bg-transparent">
                <TableRow className="font-semibold hover:bg-transparent">
                  <TableCell className="px-4 py-3.5" colSpan={4}>
                    Owed now
                  </TableCell>
                  <TableCell className="px-4 py-3.5 text-right">
                    <span className="inline-block py-1 total-rule">
                      <Money kobo={balance} />
                    </span>
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </Card>
        </>
      )}
    </>
  );
}
