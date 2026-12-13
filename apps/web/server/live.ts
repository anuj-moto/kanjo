// Live updates for the floor. Server only, like everything in server/: it is never imported by a client component (the
// browser gets only what liveConfig() returns, passed down as a prop, and never the secret key).
//
// A ping names channels and carries no data: it only says "something here changed", and whoever listens reads again
// through its own permission-checked feed. Channel names come from the database (`floor:<key>`, `menu:<key>`,
// `visit:<key>`, `device:<key>`), so knowing a name is the only way to listen.
//
// Sending goes through Supabase Realtime's REST broadcast endpoint, as public channels (`private: false`), after the
// response has gone (Next's after()), so a ping never slows a tap and a failed ping never fails one: the screens also
// refetch on a timer. Endpoint: POST <SUPABASE_URL>/realtime/v1/api/broadcast with
// `{ "messages": [{ "topic", "event", "payload", "private" }] }` (https://supabase.com/docs/guides/realtime/broadcast,
// "Broadcast using the REST API"; the same body realtime-js sends from RealtimeChannel.send()).

import { after } from 'next/server';
import { env } from '../lib/env';
import type { LiveConfig } from '../lib/live-config';
import { headers } from './db';

export type { LiveConfig } from '../lib/live-config';

const DEFAULT_POLL_MS = 15000;
const EVENT = 'changed';
const SEND_TIMEOUT_MS = 5000;

/** The pings sent while `KANJO_LIVE=record`, for tests to read (each ping's channels once, in order). */
export const livePings: string[] = [];

/** `KANJO_LIVE`: `off`, `record`, or anything else (unset included) `on`. */
function liveMode(): LiveConfig['mode'] {
  const asked = (process.env.KANJO_LIVE ?? '').trim().toLowerCase();
  return asked === 'off' || asked === 'record' ? asked : 'on';
}

/** One request for all the channels: a data-free `changed` broadcast on each. Logs and moves on; never throws. */
async function broadcast(channels: string[]): Promise<void> {
  try {
    const res = await fetch(`${env('SUPABASE_URL')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      cache: 'no-store',
      headers: { ...(await headers('service')), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: channels.map((topic) => ({ topic, event: EVENT, payload: {}, private: false })),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!res.ok)
      console.error(`Live update not sent (${res.status})`, (await res.text().catch(() => '')).slice(0, 200));
  } catch (e) {
    console.error('Live update not sent', e);
  }
}

/**
 * Tells the listeners on these channels that something changed. Fire and forget: the send happens after the response
 * (inside a request) and never throws. Repeated channels are sent once; an empty list sends nothing.
 */
export function ping(channels: string[]): void {
  try {
    const wanted = [
      ...new Set(
        (Array.isArray(channels) ? channels : []).filter((c): c is string => typeof c === 'string' && c.length > 0),
      ),
    ];
    if (!wanted.length) return;
    const mode = liveMode();
    if (mode === 'off') return;
    if (mode === 'record') {
      livePings.push(...wanted);
      return;
    }
    try {
      after(() => broadcast(wanted));
    } catch {
      void broadcast(wanted); // outside a request (a script): send now, without waiting for it
    }
  } catch (e) {
    console.error('Live update not sent', e);
  }
}

/**
 * `KANJO_LIVE` (`on`, the default; `off`; `record` for tests) and `KANJO_LIVE_POLL_MS` (a whole number of milliseconds,
 * 15000 when unset or not a positive number), with the Supabase URL and the publishable key, for a client to listen.
 */
export function liveConfig(): LiveConfig {
  const poll = Number((process.env.KANJO_LIVE_POLL_MS ?? '').trim());
  return {
    mode: liveMode(),
    url: env('SUPABASE_URL'),
    key: env('SUPABASE_PUBLISHABLE_KEY'),
    pollMs: Number.isInteger(poll) && poll > 0 ? poll : DEFAULT_POLL_MS,
  };
}
