import { randomUUID } from 'node:crypto';
import { cookieJar, signedOut } from './next';
import { GET as feedRoute } from '@/app/t/[token]/feed/route';
import { DELETE as cancelRoute, POST as orderRoute } from '@/app/t/[token]/order/route';
import { POST as billRoute } from '@/app/t/[token]/bill/route';

// Guests' phones at a table, for the scenarios and the simulator: each phone keeps its own signed `kanjo_guest` cookie
// (the device id the guest route handlers give it on its first call) and its own address, and calls the table's route
// handlers (/t/<code>/feed, /order, /bill) exactly as the guest page does: same-origin, JSON, at most 8 kB. A phone has
// no session: each call clears the cookie jar first, so the next staff step must `as()` its person again.

const ORIGIN = 'http://localhost:3000'; // what the mocked next/headers says the host is
const HOST = 'localhost:3000';

/** One guest's phone: its device cookie (none until its first call) and the address its requests come from. */
export interface Phone {
  label: string;
  ip: string;
  cookie: string | null;
}

let addresses = 0;
/** A new address in 198.18.0.0/15 (set aside for testing), different for every phone unless one is given. */
export function nextIp(): string {
  addresses += 1;
  return `198.${18 + (Math.floor(addresses / 65_000) % 2)}.${Math.floor(addresses / 250) % 256}.${(addresses % 250) + 1}`;
}
export const phone = (label: string, ip: string = nextIp()): Phone => ({ label, ip, cookie: null });

/** A route handler's answer: the status, the JSON body (null when empty) and the ETag. */
export interface Answer<T = any> {
  status: number;
  body: T;
  etag: string | null;
  setsCookie: boolean;
}

/** A dish as the guest page sends it. */
export interface GuestLine {
  dish_id: string;
  qty: number;
  note?: string | null;
}

const params = (token: string) => ({ params: Promise.resolve({ token }) });

function request(
  p: Phone,
  token: string,
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
  extra: Record<string, string> = {},
) {
  const headers = new Headers({ host: HOST, 'x-forwarded-for': p.ip, ...extra });
  // A browser sends Origin with a POST or a DELETE; a same-origin GET carries none.
  if (method !== 'GET' && !('origin' in extra)) headers.set('origin', ORIGIN);
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers.set('content-type', 'application/json');
  }
  return new Request(`${ORIGIN}/t/${encodeURIComponent(token)}/${path}`, init);
}

/** Runs one call as this phone: only its own cookie in the jar, and whatever cookie the answer sets kept for next time. */
async function asPhone(p: Phone, run: () => Promise<Response>): Promise<Answer> {
  signedOut();
  if (p.cookie) cookieJar().set('kanjo_guest', p.cookie);
  const res = await run();
  const after = cookieJar().get('kanjo_guest') ?? null;
  const setsCookie = after !== null && after !== p.cookie;
  if (after) p.cookie = after;
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, etag: res.headers.get('etag'), setsCookie };
}

/** GET /t/<code>/feed: the table as this phone sees it (`ifNoneMatch` for the 304 a poll gets while nothing changed). */
export const feed = (p: Phone, token: string, o: { ifNoneMatch?: string; headers?: Record<string, string> } = {}) =>
  asPhone(p, () =>
    feedRoute(
      request(p, token, 'feed', 'GET', undefined, {
        ...(o.ifNoneMatch ? { 'if-none-match': o.ifNoneMatch } : {}),
        ...o.headers,
      }),
      params(token),
    ),
  );

/** POST /t/<code>/order: sends an order to the waiter, with a fresh key unless one is given (a retry sends the same). */
export const order = (
  p: Phone,
  token: string,
  lines: GuestLine[],
  o: { key?: string; headers?: Record<string, string> } = {},
) =>
  asPhone(p, () =>
    orderRoute(
      request(
        p,
        token,
        'order',
        'POST',
        { key: o.key ?? randomUUID(), lines: lines.map((l) => ({ note: null, ...l })) },
        o.headers,
      ),
      params(token),
    ),
  );

/** DELETE /t/<code>/order: takes back this phone's own order while it waits. */
export const cancel = (p: Phone, token: string, orderId: number) =>
  asPhone(p, () => cancelRoute(request(p, token, 'order', 'DELETE', { order_id: orderId }), params(token)));

/** POST /t/<code>/bill: asks the waiter for the bill. */
export const askForBill = (p: Phone, token: string) =>
  asPhone(p, () => billRoute(request(p, token, 'bill', 'POST', {}), params(token)));

/** The order id from a 200 answer to POST /order, or a failure naming what came back instead. */
export function orderId(a: Answer): number {
  if (a.status !== 200 || typeof a.body?.order_id !== 'number')
    throw new Error(`The order was not taken: ${a.status} ${JSON.stringify(a.body)}`);
  return a.body.order_id as number;
}
