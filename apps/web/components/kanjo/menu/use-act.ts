'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';

export type ActResult = { ok: true } | { ok: false; message: string };

/**
 * Runs a server action for the menu and tables screens: a refusal shows where the person is looking (`problem`), a
 * success says so in a toast and refreshes the screen, and a request that never arrived says so.
 */
export function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (work: () => Promise<ActResult>, success: string | null, after: () => void = () => {}) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await work();
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        if (success) toast.success(success);
        after();
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, setProblem, run };
}
