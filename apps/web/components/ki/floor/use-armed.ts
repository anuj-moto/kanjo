'use client';
import { useEffect, useState } from 'react';

/**
 * False for the first `ms` after the component appears, then true. A card that arrives on a live screen can land under a
 * finger that was reaching for what was there before; its buttons stay visibly disabled for this moment (a person sees
 * why nothing happened, and a browser test waits for them to be enabled), so that tap can't press them.
 */
export function useArmed(ms = 700): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return armed;
}
