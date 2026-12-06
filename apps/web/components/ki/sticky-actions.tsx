import type { ReactNode } from 'react';
import { cn } from 'cn';

/**
 * The main action of a long form, kept in reach: pinned above the tab bar on a phone, in the flow on a wide screen.
 * The page leaves room for it at the bottom so nothing hides behind it.
 */
export function StickyActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('sticky bottom-[calc(var(--tabbar-h)+var(--tabbar-gap)*2+env(safe-area-inset-bottom))] z-20 -mx-4 mt-6 border-t bg-background/90 px-4 py-3 backdrop-blur-md lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none', className)}>
      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">{children}</div>
    </div>
  );
}
