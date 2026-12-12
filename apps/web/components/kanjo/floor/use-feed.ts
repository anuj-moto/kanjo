'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLive } from '@/lib/use-live';

/** What a screen needs to listen, as the server's liveConfig() gives it (passed down as a prop). */
export type LiveConfig = Parameters<typeof useLive>[0];

/**
 * A live floor screen's data: it starts with what the server rendered, and reads its feed again whenever something on
 * its channels may have changed (and after each of its own changes, through `refetch`). The feed answers 304 while
 * nothing changed. A feed that says the session or the access has gone (401, 403, 404) hands over to the page, which
 * signs in or goes home. Any other failure (a passing 502 on a wall tablet) is left alone: the next poll tries again.
 */
export function useFeed<T extends { rev: string }>(url: string, initial: T, config: LiveConfig, channels: string[]) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const etag = useRef(`"${initial.rev}"`);
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  // A fresh render from the server (after a navigation or a refresh) replaces what the feed had.
  useEffect(() => {
    setData(initial);
    etag.current = `"${initial.rev}"`;
  }, [initial]);

  const read = useCallback(async () => {
    try {
      const res = await fetch(url, { headers: { 'If-None-Match': etag.current }, cache: 'no-store' });
      if (res.status === 304) return;
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        router.refresh();
        return;
      }
      if (!res.ok) return;
      const next = (await res.json()) as T;
      etag.current = res.headers.get('ETag') ?? `"${next.rev}"`;
      setData(next);
    } catch {
      /* offline for a moment: the next poll tries again */
    }
  }, [url, router]);

  /** Reads the feed now; a read asked for while one is on its way runs once more after it, so nothing is missed. */
  const refetch = useCallback(async (): Promise<void> => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const run = (async () => {
      do {
        again.current = false;
        await read();
      } while (again.current);
    })();
    running.current = run;
    try {
      await run;
    } finally {
      running.current = null;
    }
  }, [read]);

  const { connected } = useLive(config, channels, () => {
    void refetch();
  });
  return { data, refetch, connected };
}

/** The time now, ticking every `everyMs`; null until the screen is on the phone, so the server's render stays the same. */
export function useNow(everyMs = 15_000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
