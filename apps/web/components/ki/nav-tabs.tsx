'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { cn } from 'cn';

const FADE = 28;

/**
 * Tabs that are places: each one its own address, so Back and a shared link land on the right one. On a narrow screen
 * they scroll sideways: the current tab is brought into view, and an edge fades wherever there are more tabs to see.
 */
export function NavTabs({ label, items, className }: { label: string; items: { href: string; label: string; current: boolean }[]; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const [more, setMore] = useState({ before: false, after: false });

  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const on = nav.querySelector<HTMLElement>('[aria-current=page]');
    if (on) nav.scrollLeft = Math.max(0, on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2);
    const measure = () => setMore({ before: nav.scrollLeft > 1, after: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1 });
    measure();
    nav.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => { nav.removeEventListener('scroll', measure); window.removeEventListener('resize', measure); };
  }, []);

  const mask = more.before || more.after
    ? `linear-gradient(to right, ${more.before ? `transparent, #000 ${FADE}px` : '#000'}, ${more.after ? `#000 calc(100% - ${FADE}px), transparent` : '#000'})`
    : undefined;
  return (
    <nav ref={ref} aria-label={label} style={{ maskImage: mask, WebkitMaskImage: mask }}
      className={cn('relative -mx-4 mb-7 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden', className)}>
      <div className="inline-flex min-w-max gap-2">
        {items.map((t) => (
          <Link key={t.href} href={t.href} aria-current={t.current ? 'page' : undefined}
            className={cn('inline-flex h-10 shrink-0 items-center rounded-full border px-4 text-[0.9375rem] font-semibold whitespace-nowrap transition-[background-color,color,transform] active:scale-[0.97] pointer-coarse:h-11',
              t.current ? 'border-selected bg-selected text-selected-foreground' : 'border-border bg-card text-foreground hover:bg-accent')}>
            {t.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
