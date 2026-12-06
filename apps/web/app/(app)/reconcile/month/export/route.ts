import { sheetFile, monthOf } from '@/server/accountant';
import { getViewer, has } from '@/server/session';

/** The month's purchases sheet as a CSV, in the old sheet's columns. The frozen copy once the accountant has signed. */
export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.outlet || !has(v, 'owner', 'accountant')) return new Response('Not allowed', { status: 403 });
  const month = monthOf(new URL(req.url).searchParams.get('month') ?? undefined);
  const f = await sheetFile(v.person.id, v.outlet.id, month);
  return new Response(f.csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="purchases-${month.slice(0, 7)}${f.frozen ? '' : '-draft'}.csv"`,
      'Cache-Control': 'no-store',
      ...(f.sha256 ? { 'X-Sheet-SHA256': f.sha256 } : {}),
    },
  });
}
