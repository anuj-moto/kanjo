import type { ReactNode } from 'react';
import Image from 'next/image';
import { cn } from 'cn';
import { Lockup } from '../brand';
import { PHOTOS, type Photo } from './photos';

/**
 * The frame for signing in and the screens around it. A photograph sets the evening: warm lamps in a dark cafe. On a phone it's a band across the top with the wordmark on it, and the form rises over its foot on the page's
 * stone; on a wide screen the photograph takes the left half, with the headline and a line under it (`note`) set in
 * ivory over a graphite shade, and the form sits on the right.
 */
export function AuthShell({
  children,
  footer,
  className,
  headline = 'Every rupee in its place.',
  note = 'Bills, orders, the day’s close and the books, checked as they happen.',
  photo = PHOTOS.lamp,
}: {
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  headline?: ReactNode;
  note?: ReactNode;
  photo?: Photo;
}) {
  return (
    <div className="min-h-dvh bg-background lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <aside className="relative h-[44dvh] min-h-72 overflow-hidden bg-(color:--cover) lg:sticky lg:top-0 lg:h-dvh">
        <Image
          src={photo.src}
          alt=""
          priority
          placeholder="blur"
          fill
          sizes="(min-width: 1024px) 55vw, 100vw"
          className="object-cover"
          style={{ objectPosition: photo.position }}
        />
        <div
          aria-hidden
          className="absolute inset-0 bg-linear-to-b from-cover/65 via-transparent via-35% to-transparent lg:bg-linear-to-t lg:from-cover/95 lg:via-cover/35 lg:via-50% lg:to-cover/20"
        />
        {/* A phone: the photograph fades into the page, and the form rises over the fade. No sheet edge. */}
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-3/5 bg-linear-to-t from-background from-10% via-background/80 via-50% to-transparent lg:hidden"
        />
        {/* A wide screen: the photograph fades into the form's side, so there is no edge down the middle. */}
        <div
          aria-hidden
          className="absolute inset-y-0 right-0 hidden w-1/2 bg-linear-to-r from-transparent via-background/70 via-60% to-background lg:block"
        />
        <div className="relative flex h-full flex-col justify-between px-6 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-10 text-cover-foreground lg:p-12 lg:pb-16">
          <Lockup size="md" tone="light" />
          <div className="hidden lg:block">
            <p className="max-w-lg font-title text-2xl font-semibold text-balance">{headline}</p>
            <p className="mt-5 max-w-md text-[1.0625rem] leading-relaxed text-cover-muted">{note}</p>
          </div>
        </div>
      </aside>

      <main className="relative -mt-24 flex min-h-[calc(56dvh+6rem)] flex-col px-6 pt-4 pb-[calc(env(safe-area-inset-bottom)+2rem)] sm:px-10 lg:mt-0 lg:min-h-dvh lg:justify-center lg:rounded-none lg:bg-background lg:py-16">
        <div className={cn('mx-auto w-full max-w-sm animate-rise', className)}>{children}</div>
        {footer ? <div className="mx-auto mt-auto w-full max-w-sm pt-10 lg:mt-12">{footer}</div> : null}
      </main>
    </div>
  );
}
