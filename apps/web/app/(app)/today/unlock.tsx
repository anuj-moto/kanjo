'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { LockOpen } from 'lucide-react';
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
import { Label } from '@/components/ui/label';
import { unlockTheDay } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

/** The owner reopens a locked day with a written reason. It relocks by itself at the outlet's next lock time (`relock`, as "11:00 am"). */
export function UnlockButton({
  date,
  label,
  relock,
  cta = 'Unlock',
  primary = false,
  className,
}: {
  date: string;
  label: string;
  relock: string;
  cta?: string;
  primary?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const run = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await unlockTheDay(date, reason);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(`${label} is open until the next ${relock}`);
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
        variant={primary ? 'default' : 'outline'}
        className={className ?? 'h-10 px-4'}
        onClick={() => {
          setReason('');
          setProblem(null);
          setOpen(true);
        }}
      >
        <LockOpen aria-hidden />
        {cta}
      </Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Unlock {label}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Late entries can go to this day until the next {relock}, then it locks again. The GM and the accountant
                are told why.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="px-5">
              <Label htmlFor="unlock-reason" className="font-semibold">
                Why (needed)
              </Label>
              <Textarea
                id="unlock-reason"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="For example: the AZADPUR FRESH VEG CO bill from Tuesday was found in the office"
                className="mt-2"
              />
              {problem ? (
                <p role="alert" className="mt-2 text-sm font-medium text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <ResponsiveDialogFooter>
              <Button size="lg" disabled={busy || reason.trim().length < 5} onClick={run}>
                {busy ? <Spinner aria-hidden /> : null}Unlock the day
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
