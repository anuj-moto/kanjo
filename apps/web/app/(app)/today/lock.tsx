'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Spinner } from '@/components/ui/spinner';
import { lockTheDay } from './actions';

/** The owner or the GM locks a finished day now, without waiting for the clock. Reopening it takes the owner's unlock. */
export function LockButton({ date, label }: { date: string; label: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await lockTheDay(date);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(`${label} is locked`);
        setOpen(false);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-10 px-4"
        onClick={() => {
          setProblem(null);
          setOpen(true);
        }}
      >
        <Lock aria-hidden />
        Lock
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Lock {label}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                No more entries go to this day. Anything late posts to today, linked to it. Only the owner can unlock
                it, with a reason.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            {problem ? (
              <p role="alert" className="px-5 text-sm font-medium text-destructive">
                {problem}
              </p>
            ) : null}
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy} onClick={run}>
                {busy ? <Spinner aria-hidden /> : <Lock aria-hidden />}Lock the day
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
