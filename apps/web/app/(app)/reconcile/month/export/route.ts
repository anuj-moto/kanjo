import { sheetFile, monthOf } from '@/server/accountant';
import { select } from '@/server/db';
import { REPORTS, fileName, reportTable, tableCsv, tallyFile, type ReportKey } from '@/server/month-reports';
import { tablesXlsx } from '@/server/reports/xlsx';
import { getViewer, has } from '@/server/session';
import { plainName } from '@/components/kanjo/format';

export const runtime = 'nodejs';
export const maxDuration = 60;

const TYPES = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xml: 'application/xml; charset=utf-8',
} as const;

/**
 * The month's files for the accountant. With no report: the purchases sheet as a CSV in the old sheet's columns (the
 * frozen copy once the accountant has signed). With one: that report as CSV or Excel, built from the books now, or the
 * month's entries as Tally vouchers. Each named "draft" until the month is signed.
 */
export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.outlet || !has(v, 'owner', 'accountant')) return new Response('Not allowed', { status: 403 });
  const q = new URL(req.url).searchParams;
  const month = monthOf(q.get('month') ?? undefined);
  const asked = q.get('report');

  if (!asked) {
    const f = await sheetFile(v.person.id, v.outlet.id, month);
    return new Response(f.csv, {
      headers: {
        'Content-Type': TYPES.csv,
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="purchases-${month.slice(0, 7)}${f.frozen ? '' : '-draft'}.csv"`,
        ...(f.sha256 ? { 'X-Sheet-SHA256': f.sha256 } : {}),
      },
    });
  }

  const report = (Object.keys(REPORTS) as ReportKey[]).find((r) => r === asked);
  if (!report) return new Response('No such report.', { status: 400 });
  const [close] = await select<{ accountant_signed_at: string | null; owner_signed_at: string | null }>(
    { personId: v.person.id },
    `month_closes?select=accountant_signed_at,owner_signed_at&outlet_id=eq.${v.outlet.id}&month=eq.${month}`,
  );
  const signed = !!(close?.accountant_signed_at && close?.owner_signed_at);

  if (report === 'tally') {
    return new Response(await tallyFile(v.outlet.id, month), {
      headers: {
        'Content-Type': TYPES.xml,
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${fileName(report, month, signed, 'xml')}"`,
      },
    });
  }
  const format = q.get('format') === 'xlsx' ? 'xlsx' : 'csv';
  const table = await reportTable(v.outlet.id, month, report);
  const to = new Date(`${month}T00:00:00Z`);
  to.setUTCMonth(to.getUTCMonth() + 1);
  to.setUTCDate(0);
  const body =
    format === 'csv'
      ? tableCsv(table)
      : await tablesXlsx(
          {
            outlet: v.outlet.name,
            business: v.business?.name,
            from: month,
            to: to.toISOString().slice(0, 10),
            by: plainName(v.signedIn.display_name),
            at: new Date(),
          },
          [table],
        );
  return new Response(new Uint8Array(typeof body === 'string' ? new TextEncoder().encode(body) : body), {
    headers: {
      'Content-Type': TYPES[format],
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${fileName(report, month, signed, format)}"`,
    },
  });
}
