import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

const SIZE = {
  sm: { circle: 'size-11', icon: 'size-5', stroke: 1.5 }, // beside a line of text, in a section
  md: { circle: 'size-[4.5rem]', icon: 'size-7', stroke: 1.25 }, // an empty screen
  lg: { circle: 'size-32', icon: 'size-12', stroke: 1 }, // the welcome slides
} as const;

/** The icon that tells an empty or waiting moment what it's about: one fine icon in a white coin with a hairline edge. */
export function SpotIcon({
  icon: Icon,
  size = 'md',
  className,
}: {
  icon: LucideIcon;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  const s = SIZE[size];
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-lg border border-rule text-foreground/80',
        s.circle,
        className,
      )}
    >
      <Icon className={s.icon} strokeWidth={s.stroke} />
    </span>
  );
}
