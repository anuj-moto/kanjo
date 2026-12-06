import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

const SIZE = {
  sm: { circle: 'size-11', icon: 'size-5', stroke: 1.9 },                          // beside a line of text, in a section
  md: { circle: 'size-16 ring-8 ring-mint/50', icon: 'size-7', stroke: 1.75 },     // an empty screen
  lg: { circle: 'size-32 ring-[14px] ring-card/60', icon: 'size-14', stroke: 1.5 }, // the welcome slides
} as const;

/** The icon that tells an empty or waiting moment what it's about: one icon, in ink, in a soft neutral circle. */
export function SpotIcon({ icon: Icon, size = 'md', className }: { icon: LucideIcon; size?: keyof typeof SIZE; className?: string }) {
  const s = SIZE[size];
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center rounded-full bg-mint text-foreground/75', s.circle, className)}>
      <Icon className={s.icon} strokeWidth={s.stroke} />
    </span>
  );
}
