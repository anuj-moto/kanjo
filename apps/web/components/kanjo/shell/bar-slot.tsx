'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Puts a screen's own control into the phone's outlet bar (the slot the shell leaves at its right end). */
export function InOutletBar({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSlot(document.getElementById('outlet-bar-slot'));
  }, []);
  return slot ? createPortal(children, slot) : null;
}
