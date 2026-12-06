'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarRange } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogTrigger,
} from '@/components/ki/responsive-dialog';

/** Any two dates: the charts pick days, weeks or months by how long the range is. */
export function RangePicker({ from, to, max, current }: { from: string; to: string; max: string; current: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const ok = !!a && !!b && a <= b;
  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => { setOpen(o); if (o) { setA(from); setB(to); } }}>
      <ResponsiveDialogTrigger asChild>
        <Button variant={current ? 'default' : 'outline'} size="sm"><CalendarRange aria-hidden />Dates</Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Choose the dates</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>Up to six weeks shows each day; up to half a year, each week; longer, each month.</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="grid grid-cols-2 gap-3">
            <div><Label htmlFor="ins-from" className="font-semibold">From</Label><Input id="ins-from" type="date" max={max} className="mt-2" value={a} onChange={(e) => setA(e.target.value)} /></div>
            <div><Label htmlFor="ins-to" className="font-semibold">To</Label><Input id="ins-to" type="date" max={max} className="mt-2" value={b} onChange={(e) => setB(e.target.value)} /></div>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button size="lg" disabled={!ok} onClick={() => { setOpen(false); router.push(`/insights?range=custom&from=${a}&to=${b}`); }}>Show these dates</Button>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
