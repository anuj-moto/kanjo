import { ACCOUNTS, type AccountCode } from '@ki/core';
import { ENTRY_LABEL, entryAmount, type Entry } from '@/server/books';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '../money';
import { clock, longDate, plainName } from '../format';
import { ENTRY_ICON, entryTitle } from './entry-icons';
import { EntrySheet } from './entry-sheet';

const accountName = (code: string) => ACCOUNTS[code as AccountCode]?.name ?? code;

function EntryRow({ entry, by }: { entry: Entry; by: string | null }) {
  const Icon = ENTRY_ICON[entry.entry_type];
  return (
    <div className="flex items-center gap-3.5 px-4 py-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-foreground">
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{entryTitle(entry.memo)}</div>
        <div className="truncate text-sm text-muted-foreground">
          {by ? `${by}, ` : ''}{clock(entry.posted_at)}
        </div>
      </div>
      <Money kobo={entryAmount(entry)} className="shrink-0 font-semibold" />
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
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-card text-foreground"><Icon aria-hidden className="size-5" /></span>
        <Money kobo={entryAmount(entry)} variant="stat" />
      </div>
      <dl className="divide-y rounded-xl border">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 px-4 py-2.5 text-[0.9375rem]">
            <dt className="text-muted-foreground">{k}</dt><dd className="text-right font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className="mb-2 px-1 text-sm font-semibold text-muted-foreground">How it was posted</h3>
        <div className="overflow-hidden rounded-xl border">
          <Table className="text-[0.9375rem]">
            <TableHeader className="bg-muted/50">
              <TableRow><TableHead className="px-3">Account</TableHead><TableHead className="text-right">Debit</TableHead><TableHead className="px-3 text-right">Credit</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {entry.journal_lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="px-3 py-2.5 whitespace-normal">
                    <div className="font-medium">{accountName(l.account_code)}</div>
                    <div className="text-xs text-muted-foreground">
                      <span className="figures">{l.account_code}</span>{l.supplier_id ? `, ${suppliers.get(l.supplier_id) ?? 'supplier'}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="py-2.5 text-right align-top">{l.debit_kobo ? <Money kobo={l.debit_kobo} /> : null}</TableCell>
                  <TableCell className="px-3 py-2.5 text-right align-top">{l.credit_kobo ? <Money kobo={l.credit_kobo} /> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter className="bg-transparent">
              <TableRow className="font-semibold">
                <TableCell className="px-3 py-2.5">Total</TableCell>
                <TableCell className="py-2.5 text-right"><Money kobo={debits} /></TableCell>
                <TableCell className="px-3 py-2.5 text-right"><Money kobo={credits} /></TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      </div>
    </div>
  );
}

/** Entries as tappable rows; each opens its lines in a sheet. Same props as before, so every screen can use it. */
export function EntryList({ entries, names, suppliers }: { entries: Entry[]; names: Map<string, string>; suppliers: Map<string, string> }) {
  return (
    <Card className="gap-0 overflow-hidden py-0"><ul className="divide-y">
      {entries.map((e) => {
        const by = e.posted_by ? plainName(names.get(e.posted_by) ?? 'someone') : null;
        return (
          <li key={e.id}>
            <EntrySheet row={<EntryRow entry={e} by={by} />} title={entryTitle(e.memo)} description={`${ENTRY_LABEL[e.entry_type]}, entry ${e.id}`}>
              <EntryDetail entry={e} by={by} suppliers={suppliers} />
            </EntrySheet>
          </li>
        );
      })}
    </ul></Card>
  );
}
