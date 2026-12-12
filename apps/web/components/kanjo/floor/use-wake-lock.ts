'use client';
import { useEffect, useState } from 'react';

/**
 * Keeps the screen on while the page is open, where the browser can (the Wake Lock API): the Station on a wall tablet,
 * the Floor on a waiter's phone. The browser drops the lock when the tab is hidden (and may drop it on low battery); it
 * is asked for again whenever the tab is visible and holds none. True while the lock is held.
 */
export function useWakeLock(): boolean {
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    const hold = async () => {
      if (stopped || !('wakeLock' in navigator) || document.visibilityState !== 'visible' || (lock && !lock.released))
        return;
      try {
        const got = await navigator.wakeLock.request('screen');
        if (stopped) {
          void got.release().catch(() => {});
          return;
        }
        lock = got;
        setAwake(true);
        got.addEventListener('release', () => {
          if (lock === got) {
            lock = null;
            setAwake(false);
          }
        });
      } catch {
        setAwake(false);
      }
    };
    void hold();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void hold();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release().catch(() => {});
    };
  }, []);
  return awake;
}
