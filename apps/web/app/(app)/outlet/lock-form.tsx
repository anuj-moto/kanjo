'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Save } from 'lucide-react';
import { toast } from 'sonner';
import { LOCK_TIMES, lockTimeLabel } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Notice } from '@/components/kanjo/notice';
import { saveDayLock } from './actions';

/**
 * The owner's and the GM's setting for the day lock: on, days lock by themselves at the time picked, the morning
 * after; off, a day stays open until one of them locks it. Saved only when something changed.
 */
export function DayLockForm({ initial }: { initial: { auto: boolean; time: string } }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [auto, setAuto] = useState(initial.auto);
  const [time, setTime] = useState(initial.time);
  const [problem, setProblem] = useState<string | null>(null);
  const changed = auto !== initial.auto || time !== initial.time;
  const save = () =>
    start(async () => {
      setProblem(null);
      try {
        const r = await saveDayLock(auto, time);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(auto ? `Days lock at ${lockTimeLabel(time)} the next day` : 'Days lock only when you lock them');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="lock-auto" className="text-base font-semibold">
            Lock days automatically
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">
            {auto
              ? 'Each day locks by itself the next day, at the time below. Late bills go to it until then.'
              : 'A day stays open until the owner or the GM locks it from Today.'}
          </p>
        </div>
        <Switch id="lock-auto" checked={auto} onCheckedChange={setAuto} className="mt-1" />
      </div>
      {auto ? (
        <div>
          <Label htmlFor="lock-time" className="font-semibold">
            Lock time, the next day
          </Label>
          <Select value={time} onValueChange={setTime}>
            <SelectTrigger id="lock-time" className="mt-2 w-full sm:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {LOCK_TIMES.map((t) => (
                <SelectItem key={t} value={t}>
                  {lockTimeLabel(t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <p className="text-sm text-muted-foreground">
        A change starts with today. Days already locked stay locked; only the owner unlocks one.
      </p>
      {problem ? <Notice tone="stop">{problem}</Notice> : null}
      <Button size="lg" className="w-full sm:w-auto" disabled={busy || !changed} onClick={save}>
        {busy ? <Spinner aria-hidden /> : <Save aria-hidden />}Save day lock
      </Button>
    </div>
  );
}
