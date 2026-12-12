'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarRange } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from '@/components/kanjo/responsive-dialog';
import { DateField } from '@/components/kanjo/date-field';

/** Any two dates: the charts pick days, weeks or months by how long the range is. */
export function RangePicker({ from, to, max, current }: { from: string; to: string; max: string; current: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const ok = !!a && !!b && a <= b;
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setA(from);
          setB(to);
        }
      }}
    >
      <ResponsiveDialogTrigger asChild>
        {/* Set like the period tabs beside it, so "your own dates" reads as one more period, not a stray button. */}
        <button
          type="button"
          aria-current={current ? 'true' : undefined}
          className={`relative -mb-px inline-flex h-11 shrink-0 items-center gap-1.5 text-[0.9375rem] whitespace-nowrap transition-colors outline-none focus-visible:underline ${current ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground hover:text-foreground'}`}
        >
          <CalendarRange aria-hidden className="size-4" strokeWidth={1.75} />
          Dates
          {current ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" /> : null}
        </button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Choose the dates</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Up to six weeks shows each day; up to half a year, each week; longer, each month.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="ins-from" className="font-semibold">
                From
              </Label>
              <DateField id="ins-from" max={max} className="mt-2" value={a} onChange={setA} />
            </div>
            <div>
              <Label htmlFor="ins-to" className="font-semibold">
                To
              </Label>
              <DateField id="ins-to" max={max} className="mt-2" value={b} onChange={setB} />
            </div>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button
              size="lg"
              disabled={!ok}
              onClick={() => {
                setOpen(false);
                router.push(`/insights?range=custom&from=${a}&to=${b}`);
              }}
            >
              Show these dates
            </Button>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
