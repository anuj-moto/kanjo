'use client';
import { useEffect } from 'react';
import { readAll } from './actions';

/** Marks the list as read once it has been shown, so the bell's count clears. */
export function MarkRead({ unread }: { unread: number }) {
  useEffect(() => {
    if (unread) void readAll();
  }, [unread]);
  return null;
}
