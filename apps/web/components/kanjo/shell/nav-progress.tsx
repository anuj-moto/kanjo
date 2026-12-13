'use client';
import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { cn } from 'cn';

/**
 * A thin leaf bar at the top while the next screen loads, so a tap always shows it was heard. It starts on any link to
 * another screen in the app and finishes when the address changes.
 */
export function NavProgress() {
  const path = usePathname();
  const query = useSearchParams()?.toString();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setBusy(false);
  }, [path, query]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || a.target || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search))
        return;
      setBusy(true);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none fixed inset-x-0 top-0 z-[60] h-[3px] overflow-hidden transition-opacity duration-300',
        busy ? 'opacity-100' : 'opacity-0',
      )}
    >
      <div className="h-full w-full origin-left animate-crawl bg-primary" />
    </div>
  );
}
