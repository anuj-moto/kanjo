import { env } from '../../../lib/env';
import { insertOnce } from '../../../lib/db';
import { askClaude } from '../../../lib/claude';
import { bearerOk } from '../../../lib/inbound';
import { PRODUCT_NAME } from '../../../lib/brand';

export const runtime = 'nodejs';

/** Phase 0 only: one click proves the app reaches the database and Claude. Remove after go-live. */
export async function GET(req: Request): Promise<Response> {
  const token = new URL(req.url).searchParams.get('token') ?? '';
  if (!bearerOk(`Bearer ${token}`, env('KANJO_ADMIN_TOKEN'))) return new Response('unauthorised', { status: 401 });
  const results: Record<string, string> = {};
  try {
    await insertOnce('connection_tests', { source: 'app', note: 'connection check' });
    results.database = 'ok';
  } catch (e) {
    results.database = String(e);
  }
  try {
    results.claude = await askClaude(`Reply with exactly: ${PRODUCT_NAME} is connected.`);
  } catch (e) {
    results.claude = String(e);
  }
  return Response.json(results);
}
