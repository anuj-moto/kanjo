'use client';
import { useRef, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { CalendarCheck, ChartLine, ReceiptText, type LucideIcon } from 'lucide-react';
import { PRODUCT_NAME } from '@/lib/brand';
import { SpotIcon } from '../spot-icon';
import { Lockup } from '../brand';
import {
  ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogClose, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogTrigger,
} from '../responsive-dialog';

const SLIDES: { icon: LucideIcon; bg: string; title: string; body: string }[] = [
  { icon: ReceiptText, bg: 'bg-background', title: 'Every bill, checked as it lands.', body: `Snap the bill and the goods. ${PRODUCT_NAME} reads the total, checks it against the order and puts it in the books.` },
  { icon: CalendarCheck, bg: 'bg-background', title: 'Close the day in minutes.', body: 'Sales, the card slip and the cash count, checked together, so tomorrow starts clean.' },
  { icon: ChartLine, bg: 'bg-background', title: 'Every rupee, in its place.', body: 'What came in, what went out and what is owed, the moment it happens.' },
];

/** People are added by the owner; nobody signs themselves up. Said once, plainly. */
function AccountHelp() {
  return (
    <ResponsiveDialog>
      <ResponsiveDialogTrigger asChild>
        <Button variant="secondary" size="lg" className="w-full">How do I get an account?</Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Getting your account</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{PRODUCT_NAME} is for the team at your restaurant.</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-3 text-[0.9375rem]">
            <p>The owner adds you with your phone number and gives you a temporary PIN.</p>
            <p>The first time you sign in, you choose a PIN of your own. Keep it to yourself.</p>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <ResponsiveDialogClose asChild><Button size="lg">Got it</Button></ResponsiveDialogClose>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/**
 * The first time the app opens on a device: three short slides on what it's for, then sign-in. Swipe or tap the dots;
 * "Sign in" works from any slide. Seen once: a cookie remembers, so the server never shows it again.
 */
export function Welcome({ children }: { children: ReactNode }) {
  const [done, setDone] = useState(false);
  const [at, setAt] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  if (done) return <>{children}</>;
  const go = () => {
    document.cookie = 'ki_welcomed=1; max-age=31536000; path=/; samesite=lax';
    setDone(true);
    window.scrollTo(0, 0);
  };
  const show = (n: number) => track.current?.scrollTo({ left: n * track.current.clientWidth, behavior: 'smooth' });

  return (
    <div className="flex min-h-dvh flex-col bg-card lg:items-center lg:justify-center lg:bg-background lg:p-8">
      <div className="flex min-h-dvh w-full flex-col bg-card lg:min-h-0 lg:max-w-md lg:overflow-hidden lg:rounded-[2rem] lg:border lg:shadow-card">
        <div ref={track} onScroll={(e) => { const el = e.currentTarget; setAt(Math.round(el.scrollLeft / el.clientWidth)); }}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          aria-roledescription="carousel" aria-label={`What ${PRODUCT_NAME} does`}>
          {SLIDES.map((s, n) => (
            <section key={s.title} className="w-full shrink-0 snap-center" aria-roledescription="slide" aria-label={`${n + 1} of ${SLIDES.length}`}>
              <div className={cn('relative flex h-[50dvh] min-h-80 flex-col items-center overflow-hidden px-6 pt-[calc(env(safe-area-inset-top)+1.75rem)] lg:h-80 lg:min-h-0', s.bg)}>
                <Lockup size="sm" />
                <div className="grid flex-1 place-items-center">
                  <SpotIcon icon={s.icon} size="lg" className={cn('bg-card shadow-card', at === n && 'animate-rise')} />
                </div>
              </div>
              <div className="px-6 pt-8">
                <h1 className="font-display-soft text-[2.375rem] leading-[1.04] font-semibold text-foreground">{s.title}</h1>
                <p className="mt-3 text-[1.0625rem] leading-relaxed text-muted-foreground">{s.body}</p>
              </div>
            </section>
          ))}
        </div>

        <div className="mt-auto space-y-3 px-6 pt-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
          <div className="mb-5 flex justify-center gap-2">
            {SLIDES.map((s, n) => (
              <button key={s.title} type="button" aria-label={`Show slide ${n + 1}`} aria-current={at === n || undefined} onClick={() => show(n)}
                className="grid h-6 place-items-center px-0.5">
                <span className={cn('block h-2 rounded-full transition-all duration-300', at === n ? 'w-6 bg-foreground' : 'w-2 bg-border')} />
              </button>
            ))}
          </div>
          <Button size="lg" className="w-full" onClick={go}>Sign in</Button>
          <AccountHelp />
        </div>
      </div>
    </div>
  );
}
