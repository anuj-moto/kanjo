import { env } from '../lib/env';

// Reads go to Supabase's REST interface as the person using the app, so row-level security decides what they see.
// The service key is used only where the database itself requires it: posting through post_entry and the seal check.

export type Who = { personId: string } | 'service';

export class DbError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A five-minute token for one person, signed with the project's JWT secret, as Supabase Auth would issue. */
async function personToken(personId: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(
    enc.encode(
      JSON.stringify({ sub: personId, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 300 }),
    ),
  );
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(env('SUPABASE_JWT_SECRET')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

export async function headers(who: Who): Promise<Record<string, string>> {
  if (who === 'service') {
    const key = env('SUPABASE_SECRET_KEY');
    return { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
  }
  return { apikey: env('SUPABASE_PUBLISHABLE_KEY'), Authorization: `Bearer ${await personToken(who.personId)}` };
}

async function call<T>(who: Who, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      ...(await headers(who)),
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? text;
    } catch {
      /* plain text */
    }
    throw new DbError(res.status, message);
  }
  return (text ? JSON.parse(text) : null) as T;
}

/** GET a table or view with PostgREST query syntax, e.g. select('journal_entries?select=*&order=id'). */
export const select = <T>(who: Who, query: string) => call<T[]>(who, query);

/** Insert a row. `upsertOn` names a unique key whose duplicates are quietly skipped. */
export const insert = (who: Who, table: string, row: Record<string, unknown>, upsertOn?: string) =>
  call<null>(who, `${table}${upsertOn ? `?on_conflict=${upsertOn}` : ''}`, {
    method: 'POST',
    body: JSON.stringify(row),
    headers: { Prefer: upsertOn ? 'return=minimal,resolution=ignore-duplicates' : 'return=minimal' },
  });

/** Call a database function. */
export async function rpc<T>(who: Who, fn: string, args: Record<string, unknown>): Promise<T> {
  return call<T>(who, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
}

/** Every row, past the server's 1,000-row cap, a page at a time. The query must be ordered, so pages don't overlap. */
export async function selectAll<T>(who: Who, query: string, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += page) {
    const rows = await select<T>(who, `${query}&limit=${page}&offset=${offset}`);
    out.push(...rows);
    if (rows.length < page) return out;
  }
}

/** Every row a set-returning database function gives, a page at a time. */
export async function rpcAll<T>(who: Who, fn: string, args: Record<string, unknown>, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += page) {
    const rows = await call<T[]>(who, `rpc/${fn}?limit=${page}&offset=${offset}`, {
      method: 'POST',
      body: JSON.stringify(args),
    });
    out.push(...rows);
    if (rows.length < page) return out;
  }
}
