import type { Metadata } from 'next';
import { Table2 } from 'lucide-react';
import { appOrigin, guestLink, qrFigure, tableCodes, tablesAt, type TableRow } from '@/server/tables';
import { canManageMenu, requireViewer } from '@/server/session';
import { QrCode } from '@/components/kanjo/menu/qr-code';
import { EmptyState, PageHeader } from '@/components/kanjo/primitives';
import { PrintSheet } from './print-sheet';
import { tableName } from '@/components/kanjo/floor/lines';

export const metadata: Metadata = { title: 'Print the table codes' };

const PER_PAGE = 6; // two across, three down

/** The A4 sheet of table QR codes: each with the restaurant's name, the table and what to do. The owner and the GM. */
export default async function PrintTables() {
  const v = await requireViewer(canManageMenu);
  const [tables, codes, origin] = await Promise.all([tablesAt(v.person.id, v.outlet.id), tableCodes(v), appOrigin()]);
  const live = tables.filter((t) => t.active && codes.has(t.id));
  // The restaurant's own name, as its guest page shows it: the outlet's, else the business's.
  const name = v.outlet.name || v.business?.name || '';
  if (!live.length) {
    return (
      <div className="max-w-2xl">
        <PageHeader title="Print the table codes" back={{ href: '/tables', label: 'Tables' }} />
        <EmptyState icon={Table2} title="No tables in use">
          Add a table first. Each gets its own QR code.
        </EmptyState>
      </div>
    );
  }
  const pages: TableRow[][] = [];
  for (let i = 0; i < live.length; i += PER_PAGE) pages.push(live.slice(i, i + PER_PAGE));
  return (
    <PrintSheet count={live.length}>
      {pages.map((page, p) => (
        <section key={p} className="kanjo-print-page" aria-label={`Page ${p + 1} of ${pages.length}`}>
          {page.map((t) => {
            const link = guestLink(origin, codes.get(t.id)!);
            return (
              <div key={t.id} className="kanjo-print-cell">
                <div className="kanjo-print-name">{name}</div>
                <QrCode
                  figure={qrFigure(link)}
                  label={`QR code for ${tableName(t.label)}`}
                  className="kanjo-print-qr"
                />
                <div className="kanjo-print-table">{tableName(t.label)}</div>
                <div className="kanjo-print-line">Scan to see the menu and order</div>
              </div>
            );
          })}
        </section>
      ))}
    </PrintSheet>
  );
}
