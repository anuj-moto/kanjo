import { select } from '@/server/db';
import { getViewer } from '@/server/session';
import { getDocument } from '@/server/storage';

/** The POS report file as it was uploaded. The database decides, as the person asking, whether they may see it. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const v = await getViewer();
  if (!v) return new Response('Sign in first', { status: 401 });
  const { id } = await params;
  if (!/^\d+$/.test(id)) return new Response('Not found', { status: 404 });
  const [r] = await select<{ file_path: string | null; file_mime: string | null }>(
    { personId: v.person.id },
    `pos_reports?select=file_path,file_mime&id=eq.${id}`,
  );
  if (!r?.file_path) return new Response('Not found', { status: 404 });
  const bytes = await getDocument(r.file_path);
  return new Response(bytes, {
    headers: {
      'Content-Type': r.file_mime ?? 'application/octet-stream',
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
