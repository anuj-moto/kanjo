import { rangeFor } from '@kanjo/core';
import { insert } from '@/server/db';
import { insights, supplierReport, transactions, trialBalanceAt } from '@/server/insights';
import {
  summaryXlsx,
  suppliersXlsx,
  tablesXlsx,
  transactionsXlsx,
  trialXlsx,
  type ReportMeta,
} from '@/server/reports/xlsx';
import { balanceSheetAt, gstr1For } from '@/server/month-reports';
import { summaryPdf, suppliersPdf, transactionsPdf, trialPdf } from '@/server/reports/pdf';
import { getViewer, has, today } from '@/server/session';
import { plainName } from '@/components/kanjo/format';
import { PRODUCT_SLUG } from '@/lib/brand';

export const runtime = 'nodejs';
export const maxDuration = 60; // a PDF of every line over months takes a while to set

const REPORTS = ['summary', 'transactions', 'suppliers', 'trial', 'bs', 'gstr1'] as const;
/** Reports that come as a spreadsheet only: a return or a statement the accountant works in. */
const SHEET_ONLY: readonly string[] = ['bs', 'gstr1'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;

/**
 * The owner's exports: a report (summary, every transaction, suppliers, trial balance) as Excel or PDF, for a period;
 * the balance sheet and the GSTR-1 draft as Excel.
 * Built fresh from the books, read as the owner, and each one noted in the audit log.
 */
export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.outlet || v.readOnly || !has(v, 'owner')) return new Response('Not allowed', { status: 403 });
  const q = new URL(req.url).searchParams;
  const report = REPORTS.find((r) => r === q.get('report'));
  const format = q.get('format') === 'pdf' ? 'pdf' : q.get('format') === 'xlsx' ? 'xlsx' : null;
  const day = today();
  const from = q.get('from') ?? '',
    to = q.get('to') ?? '';
  if (!report || !format || !DATE.test(from) || !DATE.test(to) || from > to)
    return new Response('Pick a report, a format and a period whose start comes before its end.', { status: 400 });
  if (format === 'pdf' && SHEET_ONLY.includes(report))
    return new Response('The balance sheet and the GSTR-1 come as Excel.', { status: 400 });
  const end = to > day ? day : to;
  const meta: ReportMeta = {
    outlet: v.outlet.name,
    business: v.business?.name,
    from,
    to: end,
    by: plainName(v.signedIn.display_name),
    at: new Date(),
  };
  const me = v.person.id,
    outlet = v.outlet.id;

  let body: Buffer;
  if (report === 'summary') {
    const d = await insights(me, outlet, rangeFor('custom', day, { from, to: end }));
    body = format === 'xlsx' ? await summaryXlsx(meta, d) : await summaryPdf(meta, d);
  } else if (report === 'transactions') {
    const rows = await transactions(me, outlet, from, end);
    body = format === 'xlsx' ? await transactionsXlsx(meta, rows) : await transactionsPdf(meta, rows);
  } else if (report === 'suppliers') {
    const r = await supplierReport(me, outlet, from, end);
    body = format === 'xlsx' ? await suppliersXlsx(meta, r) : await suppliersPdf(meta, r);
  } else if (report === 'bs') {
    body = await tablesXlsx(meta, [await balanceSheetAt(outlet, end)]);
  } else if (report === 'gstr1') {
    body = await tablesXlsx(meta, [await gstr1For(outlet, from, end)]);
  } else {
    const tb = await trialBalanceAt(me, outlet, end);
    body = format === 'xlsx' ? await trialXlsx(meta, tb) : await trialPdf(meta, tb);
  }

  await insert('service', 'audit_log', {
    actor: v.signedIn.id,
    action: 'export',
    detail: { report, format, from, to: end, outlet },
  }).catch(() => {
    /* a record, not a gate */
  });
  const name =
    report === 'trial'
      ? `${PRODUCT_SLUG}-trial-balance-${end}`
      : report === 'bs'
        ? `${PRODUCT_SLUG}-balance-sheet-${end}`
        : report === 'gstr1'
          ? `${PRODUCT_SLUG}-gstr-1-${from}-to-${end}-draft`
          : `${PRODUCT_SLUG}-${report}-${from}-to-${end}`;
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': TYPES[format],
      'Content-Disposition': `attachment; filename="${name}.${format}"`,
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    },
  });
}
