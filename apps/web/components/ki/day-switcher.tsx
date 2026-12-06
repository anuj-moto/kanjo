import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DayPicker, type DayOption } from './day-picker';

/** Earlier and later days either side of the day pill. */
export function DaySwitcher({ basePath, current, prev, next, days }: { basePath: string; current: DayOption; prev: DayOption | null; next: DayOption | null; days: DayOption[] }) {
  const step = (d: DayOption | null, which: 'Earlier' | 'Later') => {
    const Icon = which === 'Earlier' ? ChevronLeft : ChevronRight;
    return d ? (
      <Button asChild variant="outline" size="icon" className="rounded-full bg-card">
        <Link href={`${basePath}?date=${d.date}`} aria-label={`${which} day: ${d.label}`}><Icon aria-hidden className="size-5" /></Link>
      </Button>
    ) : (
      <Button variant="outline" size="icon" className="rounded-full bg-card" disabled aria-label={`No ${which.toLowerCase()} day`}>
        <Icon aria-hidden className="size-5" />
      </Button>
    );
  };
  return (
    <div className="flex items-center gap-2">
      {step(prev, 'Earlier')}
      <DayPicker basePath={basePath} current={current} days={days} />
      {step(next, 'Later')}
    </div>
  );
}
