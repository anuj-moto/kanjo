'use client';
import { useEffect, useRef, useState } from 'react';
import type { LiveConfig } from './live-config';

// Live updates on a screen. The server pings a channel when something changes (server/live.ts); this hook listens on
// the screen's channels through Supabase Realtime and calls `onChange`, which refetches through the screen's own
// permission-checked feed (a ping carries no data). Realtime is a safety net's partner, not the only path: the screen
// also refetches every 60 seconds while connected and every `pollMs` while not, so a lost ping costs at most a minute.
//
// The Realtime client (@supabase/realtime-js, ~17 kB gzipped) is loaded on first use with a dynamic import(), so it is
// in no page's first load. A hidden tab pauses: no refetches, pings ignored, and after 30 seconds the connection is let
// go (each open one counts against the project's Realtime connections); on coming back it reconnects and refetches
// once. With `mode` `off` or `record` (tests) it only polls.

export type { LiveConfig } from './live-config';

type Client = import('@supabase/realtime-js').RealtimeClient;

const EVENT = 'changed';
const DEBOUNCE_MS = 300; // a burst of pings (one tap can ping several channels) makes one refetch
const CONNECTED_REFETCH_MS = 60_000; // while connected, a slow refetch in case a ping was lost
const HIDDEN_CLOSE_MS = 30_000; // a tab hidden this long lets its connection go
const SLOW_FIRST_CONNECT_MS = 5_000; // a first connection slower than this may have missed a ping: refetch once
const MIN_POLL_MS = 1_000; // never more than once a second

/** The Realtime websocket address for a Supabase URL: https://x.supabase.co → wss://x.supabase.co/realtime/v1. */
const socketUrl = (url: string) => `${url.replace(/\/+$/, '').replace(/^http/i, 'ws')}/realtime/v1`;

/** Calls `onChange` when something on these channels may have changed. `connected` is true while listening live. */
export function useLive(config: LiveConfig, channels: string[], onChange: () => void): { connected: boolean } {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const [connected, setConnected] = useState(false);
  // How many times the channels have been (re)joined: the screen's very first connection may skip its read (the page
  // was just rendered); every later one reads once (the channel list changed, and a ping sent meanwhile was lost).
  const runs = useRef(0);

  const pollMs = Math.max(MIN_POLL_MS, config.pollMs > 0 ? config.pollMs : 15000);
  // The channel list as one stable value, so a new array with the same names doesn't reconnect.
  const listening = [...new Set(channels.filter((c) => typeof c === 'string' && c.length > 0))].sort().join('\n');
  const live = config.mode === 'on' && !!config.url && !!config.key && listening !== '';
  const { url, key } = config;

  useEffect(() => {
    const topics = listening ? listening.split('\n') : [];
    const started = Date.now();
    const firstRun = runs.current === 0;
    runs.current += 1;
    const joined = new Set<string>();
    let disposed = false;
    let client: Client | null = null;
    let opening = false;
    let linked = false; // every channel subscribed
    let everLinked = false;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    const visible = () => document.visibilityState === 'visible';
    const refetch = () => {
      if (debounce !== null) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        if (!disposed && visible()) latest.current();
      }, DEBOUNCE_MS);
    };
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      stopTimer();
      if (!disposed && visible()) timer = setInterval(refetch, linked ? CONNECTED_REFETCH_MS : pollMs);
    };
    const setLinked = (now: boolean) => {
      if (now === linked) return;
      linked = now;
      if (!disposed) setConnected(now);
      startTimer();
      if (now) {
        // Every link-up reads once (back after a gap, new channels joined, a slow first connection: a ping sent
        // meanwhile was missed); only the page's very first, fast connection doesn't. Unchanged, the feed answers 304.
        if (everLinked || !firstRun || Date.now() - started > SLOW_FIRST_CONNECT_MS) refetch();
        everLinked = true;
      }
    };

    const open = async () => {
      if (!live || client || opening || disposed) return;
      opening = true;
      try {
        const { RealtimeClient } = await import('@supabase/realtime-js');
        if (disposed || client || !visible()) return;
        const c = new RealtimeClient(socketUrl(url), { params: { apikey: key } });
        client = c;
        for (const topic of topics) {
          c.channel(topic, { config: { broadcast: { self: false, ack: false }, private: false } })
            .on('broadcast', { event: EVENT }, () => {
              if (client === c) refetch();
            })
            .subscribe((status) => {
              if (client !== c) return;
              if (status === 'SUBSCRIBED') joined.add(topic);
              else joined.delete(topic);
              setLinked(topics.every((t) => joined.has(t)));
            });
        }
      } catch {
        // Realtime couldn't load or connect: the timer keeps the screen fresh.
      } finally {
        opening = false;
      }
    };
    const close = () => {
      const c = client;
      client = null;
      joined.clear();
      setLinked(false);
      if (c)
        void (async () => {
          try {
            await c.removeAllChannels();
          } catch {
            /* already gone */
          }
          try {
            await c.disconnect();
          } catch {
            /* already gone */
          }
        })();
    };

    const onVisibility = () => {
      if (visible()) {
        if (closeTimer !== null) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
        void open();
        refetch();
        startTimer();
      } else {
        stopTimer();
        if (debounce !== null) {
          clearTimeout(debounce);
          debounce = null;
        }
        if (closeTimer === null)
          closeTimer = setTimeout(() => {
            closeTimer = null;
            close();
          }, HIDDEN_CLOSE_MS);
      }
    };

    startTimer();
    if (visible()) void open();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      stopTimer();
      if (debounce !== null) clearTimeout(debounce);
      if (closeTimer !== null) clearTimeout(closeTimer);
      close();
      setConnected(false); // channels changed (or the screen left): not connected until the new ones join
    };
  }, [live, url, key, listening, pollMs]);

  return { connected };
}
