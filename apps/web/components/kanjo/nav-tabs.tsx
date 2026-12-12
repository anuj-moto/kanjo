'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { cn } from 'cn';

const FADE = 28;

/**
 * Tabs that are places: each one its own address, so Back and a shared link land on the right one. On a narrow screen
 * they scroll sideways: the current tab is brought into view, and an edge fades wherever there are more tabs to see.
 */
export function NavTabs({
  label,
  items,
  className,
}: {
  label: string;
  items: { href: string; label: string; current: boolean }[];
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const [more, setMore] = useState({ before: false, after: false });

  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const on = nav.querySelector<HTMLElement>('[aria-current=page]');
    if (on) nav.scrollLeft = Math.max(0, on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2);
    const measure = () =>
      setMore({ before: nav.scrollLeft > 1, after: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1 });
    measure();
    nav.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      nav.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);

  const mask =
    more.before || more.after
      ? `linear-gradient(to right, ${more.before ? `transparent, #000 ${FADE}px` : '#000'}, ${more.after ? `#000 calc(100% - ${FADE}px), transparent` : '#000'})`
      : undefined;
  return (
    <nav
      ref={ref}
      aria-label={label}
      style={{ maskImage: mask, WebkitMaskImage: mask }}
      className={cn(
        'relative -mx-5 mb-8 [scrollbar-width:none] overflow-x-auto px-5 sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden',
        className,
      )}
    >
      <div className="flex min-w-max gap-7 border-b">
        {items.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={t.current ? 'page' : undefined}
            className={cn(
              'relative -mb-px inline-flex h-11 shrink-0 items-center text-[0.9375rem] whitespace-nowrap transition-colors',
              t.current ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
            {t.current ? (
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary" />
            ) : null}
          </Link>
        ))}
      </div>
    </nav>
  );
}
