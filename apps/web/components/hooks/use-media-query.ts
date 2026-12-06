import { useSyncExternalStore } from 'react';

/**
 * Whether a media query matches. The server and the first render answer `false` (a phone), so the HTML always matches
 * what hydrates; a wide screen switches right after. Anything that depends on it is closed on first paint anyway.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Dialogs sit in the middle of the screen from a tablet up; below that they rise from the bottom as a sheet. */
export const useDesktopDialog = () => useMediaQuery('(min-width: 768px)');
