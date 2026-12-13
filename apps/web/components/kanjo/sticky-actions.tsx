import type { ReactNode } from 'react';
import { cn } from 'cn';

/**
 * The main action of a long form, kept in reach: pinned above the tab bar on a phone, in the flow on a tablet or wider.
 * The page leaves room for it at the bottom so nothing hides behind it.
 */
export function StickyActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'sticky bottom-[calc(var(--tabbar-h)+var(--tabbar-gap)*2+env(safe-area-inset-bottom))] z-20 -mx-4 mt-6 border-t border-white/10 bg-background/60 px-4 py-3 backdrop-blur-2xl backdrop-saturate-150 md:static md:mx-0 md:border-0 md:bg-transparent md:px-0 md:py-0 md:backdrop-blur-none',
        className,
      )}
    >
      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">{children}</div>
    </div>
  );
}
