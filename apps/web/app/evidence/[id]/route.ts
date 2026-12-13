import { select } from '@/server/db';
import { getViewer } from '@/server/session';
import { getEvidence, sha256Of } from '@/server/storage';

/**
 * A bill or goods photo. The database is asked as the viewer whether they may see it (row-level security), then the
 * server streams it. Works from a phone on the Wi-Fi, where the storage server's own address isn't reachable.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) return new Response('not found', { status: 404 });
  const viewer = await getViewer();
  if (!viewer) return new Response('sign in first', { status: 401 });
  const [row] = await select<{ storage_path: string; mime: string; sha256: string }>(
    { personId: viewer.person.id },
    `evidence?select=storage_path,mime,sha256&id=eq.${id}`,
  );
  if (!row) return new Response('not found', { status: 404 });
  const bytes = await getEvidence(row.storage_path);
  // The fingerprint was taken when the photo arrived; a photo that no longer matches it has been changed.
  if ((await sha256Of(bytes)) !== row.sha256)
    return new Response('this photo no longer matches its fingerprint', { status: 409 });
  return new Response(bytes, {
    headers: { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' },
  });
}
