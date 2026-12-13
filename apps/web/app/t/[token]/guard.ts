import { isIP } from 'node:net';
import { DbError } from '@/server/db';

// What every guest route handler (feed, order, bill) does before and after the database: only the table's own page may
// call, a body is at most 8 kB, the guest's IP comes from the platform's forwarding header, and a failure answers in
// plain words, never a stack or SQL. No answer is ever stored by a browser or a cache.

const MAX_BODY_BYTES = 8 * 1024;

export const GONE = 'This table’s code isn’t working. Please ask your waiter.';
export const NOT_HERE = 'This can only be sent from the table’s own page.';
export const UNCLEAR = 'Something in that didn’t look right. Try again.';
const TOO_BIG = 'That’s too much to send at once.';
const BROKE = 'Something went wrong. Try again.';

export const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export const refuse = (status: number, error: string) => reply({ error }, status);

/**
 * The request comes from a page of this site: a browser's `Sec-Fetch-Site`, when sent, says same-origin, and `Origin`
 * names this host. A POST or DELETE always carries `Origin` from a browser, so there it is required; a same-origin GET
 * carries none, so the feed only refuses a wrong one.
 */
export function sameOrigin(request: Request, originRequired: boolean): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  if (!origin) return !originRequired;
  const host = request.headers.get('host');
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false; // "null" or garbage
  }
}

/** The JSON body, refused as too large (413) past 8 kB, before it is parsed, or as unclear (400) when it isn't JSON. */
export async function readJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const tooBig = { ok: false as const, response: refuse(413, TOO_BIG) };
  const unclear = { ok: false as const, response: refuse(400, UNCLEAR) };
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) return tooBig;
  if (!request.body) return unclear;

  // Read no further than the cap, whatever Content-Length said (it may be missing or wrong).
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return tooBig;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return unclear;
  }
}

/** The guest's address: the first one in the platform's `X-Forwarded-For`, if it is a plain IPv4 or IPv6 address. */
export function clientIp(request: Request): string | null {
  const first = (request.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim() ?? '';
  // No zone ids ("fe80::1%en0"): Postgres's inet doesn't take them.
  return first.length <= 45 && !first.includes('%') && isIP(first) !== 0 ? first : null;
}

// A refusal raised by a guest function comes back from PostgREST as a 400 with the function's own words. Postgres's own
// errors can also come back as 400s (bad input, a broken check), and their messages name columns, constraints or values
// in quotes: those are never shown.
const POSTGRES_WORDING =
  /["\\]|violates|syntax|invalid input|out of range|value too long|null value|permission denied|json/i;

/**
 * The answer when a guest database call fails: the database's refusal as a sentence (409), or else a plain line (500),
 * with the details in the server's log. `secrets` (the table's code, the device id, the IP) are blanked out of the log.
 */
export function failed(e: unknown, what: string, secrets: (string | null)[]): Response {
  if (e instanceof DbError && e.status === 400 && e.message && !POSTGRES_WORDING.test(e.message)) {
    const text = e.message.trim().replace(/^[a-z]/, (c) => c.toUpperCase());
    return refuse(409, /[.!?]$/.test(text) ? text : `${text}.`);
  }
  let detail = e instanceof Error ? e.message : String(e);
  for (const s of secrets) if (s) detail = detail.split(s).join('…');
  console.error(`guest ${what} failed`, e instanceof DbError ? e.status : '', detail);
  return refuse(500, BROKE);
}
