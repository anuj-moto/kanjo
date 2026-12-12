'use client';
import { useRef, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import Image from 'next/image';
import { PRODUCT_NAME } from '@/lib/brand';
import { Lockup } from '../brand';
import { PHOTOS, type Photo } from './photos';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from '../responsive-dialog';

const SLIDES: { photo: Photo; title: string; body: string }[] = [
  {
    photo: PHOTOS.espresso,
    title: 'Every bill, checked as it lands.',
    body: `Snap the bill and the goods. ${PRODUCT_NAME} reads the total, checks it against the order and puts it in the books.`,
  },
  {
    photo: PHOTOS.lamp,
    title: 'Close the day in minutes.',
    body: 'Sales, the card slip and the cash count, checked together, so tomorrow starts clean.',
  },
  {
    photo: PHOTOS.table,
    title: 'Every rupee, in its place.',
    body: 'What came in, what went out and what is owed, the moment it happens.',
  },
];

/** People are added by the owner; nobody signs themselves up. Said once, plainly. */
function AccountHelp() {
  return (
    <ResponsiveDialog>
      <ResponsiveDialogTrigger asChild>
        <Button variant="secondary" size="lg" className="w-full">
          How do I get an account?
        </Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Getting your account</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {PRODUCT_NAME} is for the team at your restaurant.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-3 text-[0.9375rem]">
            <p>The owner adds you with your phone number and gives you a temporary PIN.</p>
            <p>The first time you sign in, you choose a PIN of your own. Keep it to yourself.</p>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <ResponsiveDialogClose asChild>
              <Button size="lg">Got it</Button>
            </ResponsiveDialogClose>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/**
 * The first time the app opens on a device: three short slides on what it's for, each under a photograph of the
 * restaurant's day (the spices that come in, the lamp at closing, the table set for tomorrow), then sign-in. Swipe or tap the dots;
 * "Sign in" works from any slide. Seen once: a cookie remembers, so the server never shows it again.
 */
export function Welcome({ children }: { children: ReactNode }) {
  const [done, setDone] = useState(false);
  const [at, setAt] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  if (done) return <>{children}</>;
  const go = () => {
    document.cookie = 'kanjo_welcomed=1; max-age=31536000; path=/; samesite=lax';
    setDone(true);
    window.scrollTo(0, 0);
  };
  const show = (n: number) => track.current?.scrollTo({ left: n * track.current.clientWidth, behavior: 'smooth' });

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      {/* A wide screen: the photograph fills the window, shaded from the left, and the words and buttons sit on the shade. */}
      <div className="relative flex min-h-dvh w-full flex-col bg-background">
        <div
          ref={track}
          onScroll={(e) => {
            const el = e.currentTarget;
            setAt(Math.round(el.scrollLeft / el.clientWidth));
          }}
          className="flex snap-x snap-mandatory [scrollbar-width:none] overflow-x-auto overscroll-x-contain [&::-webkit-scrollbar]:hidden"
          aria-roledescription="carousel"
          aria-label={`What ${PRODUCT_NAME} does`}
        >
          {SLIDES.map((s, n) => (
            <section
              key={s.title}
              className="relative flex h-[66dvh] min-h-[26rem] w-full shrink-0 snap-center flex-col overflow-hidden bg-(color:--cover) lg:h-dvh"
              aria-roledescription="slide"
              aria-label={`${n + 1} of ${SLIDES.length}`}
            >
              {/* The photograph fills the slide and melts into the page: a shade at the top for the wordmark, a long
                  fade to the page's black at the foot, where the words sit. No edge between picture and page. */}
              <Image
                src={s.photo.src}
                alt=""
                placeholder="blur"
                fill
                priority={n === 0}
                sizes="100vw"
                className={cn(
                  'object-cover transition-transform duration-[1400ms] ease-out',
                  at === n ? 'scale-100' : 'scale-[1.06]',
                )}
                style={{ objectPosition: s.photo.position }}
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-linear-to-b from-cover/70 via-transparent via-30% to-transparent"
              />
              <div
                aria-hidden
                className="absolute inset-x-0 bottom-0 h-[72%] bg-linear-to-t from-background from-12% via-background/85 via-45% to-transparent lg:h-full lg:from-background/90 lg:from-0% lg:via-background/40 lg:via-40%"
              />
              <div
                aria-hidden
                className="absolute inset-0 hidden bg-linear-to-r from-background from-5% via-background/75 via-40% to-transparent to-80% lg:block"
              />
              <div className="relative flex items-start justify-between gap-3 px-6 pt-[calc(env(safe-area-inset-top)+1.5rem)] lg:px-16 lg:pt-12">
                <Lockup size="sm" tone="light" />
              </div>
              <div className="relative mt-auto px-6 pb-2 lg:max-w-2xl lg:px-16 lg:pb-64">
                <h1 className="font-title text-[1.75rem] leading-tight font-semibold text-balance text-foreground lg:text-[2.75rem]">
                  {s.title}
                </h1>
                <p className="mt-3 text-[1.0625rem] leading-relaxed text-muted-foreground lg:mt-5 lg:text-lg">
                  {s.body}
                </p>
              </div>
            </section>
          ))}
        </div>

        <div className="mt-auto space-y-3 px-6 pt-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] lg:absolute lg:bottom-14 lg:left-16 lg:w-96 lg:p-0">
          <div className="mb-5 flex justify-center gap-2 lg:justify-start">
            {SLIDES.map((s, n) => (
              <button
                key={s.title}
                type="button"
                aria-label={`Show slide ${n + 1}`}
                aria-current={at === n || undefined}
                onClick={() => show(n)}
                className="grid h-6 place-items-center px-0.5"
              >
                <span
                  className={cn(
                    'block h-[3px] rounded-md transition-all duration-300',
                    at === n ? 'w-8 bg-primary' : 'w-4 bg-foreground/15',
                  )}
                />
              </button>
            ))}
          </div>
          <Button size="lg" className="w-full" onClick={go}>
            Sign in
          </Button>
          <AccountHelp />
        </div>
      </div>
    </div>
  );
}
