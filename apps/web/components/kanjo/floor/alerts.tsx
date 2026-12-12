'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, Volume2, VolumeX } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import type { AlertItem } from './lines';

// Alerts for the floor's screens, with nothing to install: a chime made in the browser (no sound files), a buzz where
// the phone can, and the tab's title flashing while something waits, all repeated every 30 seconds until it's dealt
// with. Browsers play sound only after a tap on the page, so the first time there's a "Turn on sound" button; once on,
// it stays on for this browser (the next visit's first tap anywhere wakes it). The browser can also put the sound to
// sleep later (another app takes the audio, the phone locks): the switch then says so, and the next tap wakes it again.

export type { AlertItem } from './lines';

const STORE = 'kanjo-floor-sound';
const REPEAT_MS = 30_000;
const FLASH_MS = 1_000;

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
type Sound = 'off' | 'asleep' | 'on';

/** Two soft notes, rising: made with oscillators, so there is no file to fetch. */
function chime(ctx: AudioContext) {
  const start = ctx.currentTime + 0.02;
  [880, 1320].forEach((hz, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = start + i * 0.18;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.35, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.6);
  });
}

const buzz = () => {
  try {
    navigator.vibrate?.([180, 80, 180]);
  } catch {
    /* not every phone can */
  }
};

/**
 * The alerts of one screen: give it what is waiting now. It renders the sound switch and a polite live region that
 * reads out what is new; the chime, the buzz and the title run on their own. With `banner`, while the sound is asleep
 * (after a reload, or put to sleep by the browser) a full-width bar across the top of the screen says a tap turns the
 * chime back on: for a wall tablet nobody is looking at closely.
 */
export function FloorAlerts({
  items,
  className,
  banner = false,
}: {
  items: AlertItem[];
  className?: string;
  banner?: boolean;
}) {
  const ctx = useRef<AudioContext | null>(null);
  const [sound, setSoundState] = useState<Sound>('off');
  const soundRef = useRef<Sound>('off');
  const setSound = useCallback((s: Sound) => {
    soundRef.current = s;
    setSoundState(s);
  }, []);
  const disarm = useRef<(() => void) | null>(null);
  const [said, setSaid] = useState('');
  const seen = useRef<Set<string> | null>(null);
  // Several dishes ready at one table say the same thing: the title counts and shows what is waiting, once each.
  const texts = [...new Set(items.map((i) => i.text))];
  const waiting = texts.length > 0;
  const first = texts[0] ?? '';
  const count = texts.length;

  // The sound sleeps (the browser suspended or interrupted it) while it was chosen: say so, and wake it on the next tap.
  // If the browser wakes it by itself, it is on again: the banner goes and the page stops waiting for a tap.
  const armRef = useRef<() => void>(() => {});
  const onStateChange = useCallback(() => {
    if (soundRef.current === 'off') return;
    if (ctx.current?.state === 'running') {
      if (soundRef.current === 'asleep') {
        setSound('on');
        disarm.current?.();
      }
      return;
    }
    setSound('asleep');
    armRef.current();
  }, [setSound]);

  const wake = useCallback(async (): Promise<boolean> => {
    try {
      const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
      if (!Ctor) return false;
      if (!ctx.current) {
        ctx.current = new Ctor();
        ctx.current.addEventListener('statechange', onStateChange);
      }
      if (ctx.current.state !== 'running') await ctx.current.resume();
      return ctx.current.state === 'running';
    } catch {
      return false;
    }
  }, [onStateChange]);

  // The first tap or key anywhere on the page wakes the sound (a browser allows it only then); once awake, it stops listening.
  const arm = useCallback(() => {
    if (disarm.current) return;
    const onGesture = () => {
      void wake().then((ok) => {
        if (ok && soundRef.current !== 'off') {
          setSound('on');
          disarm.current?.();
        }
      });
    };
    const remove = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      disarm.current = null;
    };
    window.addEventListener('pointerdown', onGesture);
    window.addEventListener('keydown', onGesture);
    disarm.current = remove;
  }, [wake, setSound]);
  useEffect(() => {
    armRef.current = arm;
  }, [arm]);

  // A ring wakes a sleeping sound first where the browser lets it (it may refuse until the next tap); never when the
  // sound was turned off. The buzz needs no permission.
  const ring = useCallback(() => {
    const c = ctx.current;
    if (c && soundRef.current !== 'off') {
      if (c.state === 'running') chime(c);
      else
        void c.resume().then(
          () => {
            if (c.state === 'running') chime(c);
          },
          () => {},
        );
    }
    buzz();
  }, []);

  // Sound chosen before: it wakes on the first tap or key anywhere on the page.
  useEffect(() => {
    if (localStorage.getItem(STORE) !== 'on') return;
    setSound('asleep');
    arm();
    return () => {
      disarm.current?.();
    };
  }, [setSound, arm]);

  // The audio is let go with the screen.
  useEffect(
    () => () => {
      const c = ctx.current;
      ctx.current = null;
      if (c) {
        c.removeEventListener('statechange', onStateChange);
        void c.close().catch(() => {});
      }
    },
    [onStateChange],
  );

  const turnOn = async () => {
    localStorage.setItem(STORE, 'on');
    soundRef.current = 'asleep';
    if (await wake()) {
      setSound('on');
      disarm.current?.();
      ring();
    } else {
      setSound('asleep');
      arm();
    }
  };
  const turnOff = () => {
    localStorage.removeItem(STORE);
    setSound('off');
    disarm.current?.();
    void ctx.current?.suspend();
  };

  // Something new: ring now and say it. What was already waiting when the screen opened only repeats. (Runs on every
  // new list; a list with nothing new does nothing.)
  useEffect(() => {
    const now = items.map((i) => i.key);
    if (!seen.current) {
      seen.current = new Set(now);
      return;
    }
    const fresh = items.filter((i) => !seen.current!.has(i.key));
    for (const k of now) seen.current.add(k);
    if (!fresh.length) return;
    ring();
    setSaid([...new Set(fresh.map((i) => i.text))].join('. '));
  }, [items, ring]);

  // While anything waits: ring again every 30 seconds.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(ring, REPEAT_MS);
    return () => clearInterval(t);
  }, [waiting, ring]);

  // While anything waits: the tab's title flashes what is waiting (or, for anyone who asked for less motion, carries
  // the count without flashing), so a waiter on another tab sees it.
  useEffect(() => {
    if (!waiting) return;
    const base = document.title;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mine = `(${count}) ${first}`;
    let on = false;
    const show = () => {
      on = !on;
      document.title = still || on ? mine : base;
    };
    show();
    const t = still ? null : setInterval(show, FLASH_MS);
    // Put the title back only if it is still ours: a new screen may already have set its own.
    return () => {
      if (t) clearInterval(t);
      if (document.title === mine) document.title = base;
    };
  }, [waiting, first, count]);

  return (
    <div className={cn('flex items-center gap-2', className)}>
      {banner && sound === 'asleep' ? (
        <button
          type="button"
          onClick={() => {
            void turnOn();
          }}
          className="fixed inset-x-0 top-0 z-[60] flex min-h-12 w-full items-center justify-center gap-2 bg-warning px-4 py-3 pt-[max(env(safe-area-inset-top),0.75rem)] text-base font-semibold text-white shadow-card focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <BellRing aria-hidden className="size-5" />
          Tap anywhere to turn the chime on
        </button>
      ) : null}
      {sound === 'on' ? (
        <Button variant="outline" size="sm" onClick={turnOff} aria-pressed>
          <Volume2 aria-hidden />
          Sound on
        </Button>
      ) : (
        <Button
          variant={waiting ? 'default' : 'outline'}
          size="sm"
          onClick={() => {
            void turnOn();
          }}
        >
          {sound === 'asleep' ? <BellRing aria-hidden /> : <VolumeX aria-hidden />}
          {sound === 'asleep' ? 'Tap to wake sound' : 'Turn on sound'}
        </Button>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
    </div>
  );
}
