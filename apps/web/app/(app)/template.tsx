import type { ReactNode } from 'react';

/** Each screen settles in: a short fade and lift as it opens (none for anyone who has asked for less motion). */
export default function ScreenEnter({ children }: { children: ReactNode }) {
  return (
    <div className="motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1">
      {children}
    </div>
  );
}
