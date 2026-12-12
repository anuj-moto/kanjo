import Link from 'next/link';
import { ChevronRight, Printer, Table2 } from 'lucide-react';
import { appOrigin, guestLink, qrFigure, tableCodes, tablesAt, type TableRow } from '@/server/tables';
import { canManageMenu, requireViewer } from '@/server/session';
import { MoveButtons } from '@/components/kanjo/menu/move-buttons';
import { QrCode } from '@/components/kanjo/menu/qr-code';
import { EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { moveTableAction } from './actions';
import { ReplaceCode, TableButton } from './tables-forms';
import { tableName } from '@/components/kanjo/floor/lines';

export const metadata = { title: 'Tables' };

/** The outlet's tables, each with the QR code that opens the menu on a guest's phone. The owner and the GM. */
export default async function Tables() {
  const v = await requireViewer(canManageMenu);
  const canEdit = !v.readOnly;
  const [tables, codes, origin] = await Promise.all([tablesAt(v.person.id, v.outlet.id), tableCodes(v), appOrigin()]);
  const live = tables.filter((t) => t.active);
  const off = tables.filter((t) => !t.active);
  const seats = (t: TableRow) => (t.seats ? (t.seats === 1 ? '1 seat' : `${t.seats} seats`) : 'Seats not set');

  const card = (t: TableRow, i: number, all: TableRow[]) => {
    const code = codes.get(t.id);
    return (
      <li key={t.id} className="flex items-start gap-4 px-4 py-4">
        {t.active && code ? (
          <a
            href={guestLink(origin, code)}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-lg border p-1 transition-opacity hover:opacity-90"
            aria-label={`Open ${tableName(t.label)}'s guest page`}
          >
            <QrCode
              figure={qrFigure(guestLink(origin, code))}
              label={`QR code for ${tableName(t.label)}`}
              className="size-24"
            />
          </a>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className={t.active ? 'text-lg font-bold' : 'text-lg font-bold text-muted-foreground'}>
                {tableName(t.label)}
              </div>
              <p className="text-sm text-muted-foreground">{seats(t)}</p>
            </div>
            {canEdit ? (
              <span className="flex items-center">
                <MoveButtons
                  id={t.id}
                  name={tableName(t.label)}
                  first={i === 0}
                  last={i === all.length - 1}
                  move={moveTableAction}
                />
                <TableButton table={t} />
              </span>
            ) : null}
          </div>
          {!t.active ? (
            <StatusBadge tone="quiet" className="mt-2">
              Switched off
            </StatusBadge>
          ) : null}
          {t.active && canEdit ? (
            <div className="mt-3">
              <ReplaceCode id={t.id} label={t.label} />
            </div>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="max-w-2xl">
      <PageHeader title="Tables" action={canEdit ? <TableButton /> : undefined} />

      {live.length ? (
        <Link
          href="/tables/print"
          className="mb-6 flex min-h-14 items-center gap-3 rounded-2xl bg-card px-4 py-3 transition-colors hover:bg-accent/60"
        >
          <Printer aria-hidden className="size-5 shrink-0 text-brand" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">Print the QR codes</span>
            <span className="block text-sm text-muted-foreground">
              An A4 sheet, six codes to a page, each with the table&apos;s name.
            </span>
          </span>
          <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        </Link>
      ) : null}

      <Section title="In use" aside={`${live.length}`}>
        {live.length ? (
          <ListCard>
            <ul className="divide-y">{live.map((t, i) => card(t, i, live))}</ul>
          </ListCard>
        ) : (
          <EmptyState icon={Table2} title="No tables yet">
            Add each table guests sit at. Each gets its own QR code.
          </EmptyState>
        )}
      </Section>

      {off.length ? (
        <Section title="Switched off" aside={`${off.length}`}>
          <ListCard>
            <ul className="divide-y">{off.map((t, i) => card(t, i, off))}</ul>
          </ListCard>
        </Section>
      ) : null}
    </div>
  );
}
