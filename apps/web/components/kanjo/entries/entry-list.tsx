import { cn } from 'cn';
import { Fold } from '@/components/kanjo/fold';
import { ACCOUNTS, type AccountCode } from '@kanjo/core';
import { ENTRY_LABEL, entryAmount, type Entry } from '@/server/books';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '../money';
import { clock, longDate, plainName } from '../format';
import { ENTRY_ICON, entryTitle } from './entry-icons';
import { EntrySheet } from './entry-sheet';

const accountName = (code: string) => ACCOUNTS[code as AccountCode]?.name ?? code;

/** One entry. `stacked`: two columns at every size, who posted it and when under its name, the amount on the right. */
function EntryRow({ entry, by, stacked }: { entry: Entry; by: string | null; stacked?: boolean }) {
  const Icon = ENTRY_ICON[entry.entry_type];
  return (
    <div className="flex min-h-16 items-center gap-3.5 px-5 py-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border">
        <Icon aria-hidden className="size-4 text-foreground/70" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{entryTitle(entry.memo)}</div>
        <div className={cn('truncate text-[0.8125rem] text-muted-foreground', !stacked && 'sm:hidden')}>
          {by ? `${by}, ` : ''}
          <span className="figures">{clock(entry.posted_at)}</span>
        </div>
      </div>
      {stacked ? null : (
        <>
          <div className="hidden w-32 shrink-0 truncate text-[0.8125rem] text-muted-foreground sm:block">
            {by ?? ''}
          </div>
          <div className="hidden w-20 shrink-0 text-[0.8125rem] text-muted-foreground figures sm:block">
            {clock(entry.posted_at)}
          </div>
        </>
      )}
      <Money kobo={entryAmount(entry)} className="w-24 shrink-0 text-right font-semibold" />
    </div>
  );
}

function EntryDetail({ entry, by, suppliers }: { entry: Entry; by: string | null; suppliers: Map<string, string> }) {
  const Icon = ENTRY_ICON[entry.entry_type];
  const debits = entry.journal_lines.reduce((t, l) => t + l.debit_kobo, 0);
  const credits = entry.journal_lines.reduce((t, l) => t + l.credit_kobo, 0);
  const facts: [string, string][] = [
    ['Business day', longDate(entry.business_date)],
    ['Posted', `${by ? `by ${by}, ` : ''}${clock(entry.posted_at)}`],
    ...(entry.linked_business_date ? [['Belongs to', longDate(entry.linked_business_date)] as [string, string]] : []),
    ...(entry.reverses_entry_id ? [['Reverses', `Entry ${entry.reverses_entry_id}`] as [string, string]] : []),
  ];
  return (
    <div className="space-y-5 px-5 pb-6">
      <div className="flex items-center gap-3.5 rounded-xl bg-muted/60 p-4">
        <span className="grid size-11 shrink-0 place-items-center rounded-md bg-card text-foreground">
          <Icon aria-hidden className="size-5" />
        </span>
        <Money kobo={entryAmount(entry)} variant="stat" />
      </div>
      <dl className="divide-y rounded-xl border">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 px-4 py-2.5 text-[0.9375rem]">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="text-right font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className="mb-2 px-1 text-sm font-semibold text-muted-foreground">How it was posted</h3>
        <div className="overflow-hidden rounded-xl border">
          <Table className="text-[0.9375rem]">
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead className="px-3">Account</TableHead>
                <TableHead className="text-right">Debit</TableHead>
                <TableHead className="px-3 text-right">Credit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entry.journal_lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="px-3 py-2.5 whitespace-normal">
                    <div className="font-medium">{accountName(l.account_code)}</div>
                    <div className="text-xs text-muted-foreground">
                      <span className="figures">{l.account_code}</span>
                      {l.supplier_id ? `, ${suppliers.get(l.supplier_id) ?? 'supplier'}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="py-2.5 text-right align-top">
                    {l.debit_kobo ? <Money kobo={l.debit_kobo} /> : null}
                  </TableCell>
                  <TableCell className="px-3 py-2.5 text-right align-top">
                    {l.credit_kobo ? <Money kobo={l.credit_kobo} /> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter className="bg-transparent">
              <TableRow className="font-semibold">
                <TableCell className="px-3 py-2.5">Total</TableCell>
                <TableCell className="py-2.5 text-right">
                  <Money kobo={debits} />
                </TableCell>
                <TableCell className="px-3 py-2.5 text-right">
                  <Money kobo={credits} />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      </div>
    </div>
  );
}

/**
 * Entries as a table of tappable rows; each opens its lines in a sheet. `bare` leaves the frame to a panel around it.
 * `stacked` keeps two columns, the entry and its amount, with who posted it and when under the entry's name.
 */
export function EntryList({
  entries,
  names,
  suppliers,
  open,
  bare,
  stacked,
}: {
  entries: Entry[];
  names: Map<string, string>;
  suppliers: Map<string, string>;
  open?: number;
  bare?: boolean;
  stacked?: boolean;
}) {
  const body = (
    <>
      <div aria-hidden className="hidden items-center gap-3.5 border-b px-5 pt-4 pb-3 label-caps text-xs sm:flex">
        <span className="size-10 shrink-0" />
        <span className="flex-1">Entry</span>
        {stacked ? null : (
          <>
            <span className="w-32 shrink-0">By</span>
            <span className="w-20 shrink-0">Posted</span>
          </>
        )}
        <span className="w-24 shrink-0 text-right">Amount</span>
      </div>
      <ul className="divide-y">
        <Fold
          show={8}
          noun={['entry', 'entries']}
          className="px-5"
          defaultOpen={entries.findIndex((e) => e.id === open) >= 8}
        >
          {entries.map((e) => {
            const by = e.posted_by ? plainName(names.get(e.posted_by) ?? 'someone') : null;
            return (
              <li key={e.id}>
                <EntrySheet
                  defaultOpen={e.id === open}
                  row={<EntryRow entry={e} by={by} stacked={stacked} />}
                  title={entryTitle(e.memo)}
                  description={`${ENTRY_LABEL[e.entry_type]}, entry ${e.id}`}
                >
                  <EntryDetail entry={e} by={by} suppliers={suppliers} />
                </EntrySheet>
              </li>
            );
          })}
        </Fold>
      </ul>
    </>
  );
  return bare ? body : <Card className="gap-0 overflow-hidden py-0">{body}</Card>;
}
