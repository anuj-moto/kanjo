import type { ReactNode } from 'react';
import { CircleCheck, CircleX, Clock, Info, Lock, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';

export type Tone = 'ok' | 'wait' | 'stop' | 'quiet' | 'info';

// Colour is never the only signal: every tone carries its own icon and a word.
const TONES: Record<
  Tone,
  { text: string; soft: string; icon: LucideIcon; badge: 'success' | 'warning' | 'danger' | 'muted' | 'info' }
> = {
  ok: { text: 'text-success', soft: 'bg-success-soft', icon: CircleCheck, badge: 'success' },
  wait: { text: 'text-warning', soft: 'bg-warning-soft', icon: Clock, badge: 'warning' },
  stop: { text: 'text-destructive', soft: 'bg-danger-soft', icon: CircleX, badge: 'danger' },
  quiet: { text: 'text-muted-foreground', soft: 'bg-muted', icon: Lock, badge: 'muted' },
  info: { text: 'text-brand', soft: 'bg-brand-soft', icon: Info, badge: 'info' },
};

export const toneText = (tone: Tone) => TONES[tone].text;
export const toneSoft = (tone: Tone) => TONES[tone].soft;

/** A state as a small soft tag, its icon and word in the tone's ink: "Provisional", "Locked", "Inside the limit". */
export function StatusBadge({
  tone,
  icon,
  children,
  className,
}: {
  tone: Tone;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  const t = TONES[tone];
  const Icon = icon ?? t.icon;
  return (
    <Badge variant={t.badge} className={cn('gap-1 font-medium', className)}>
      <Icon aria-hidden strokeWidth={1.75} />
      {children}
    </Badge>
  );
}

/** Inline status text with its icon, for use inside a sentence or a row. */
export function Status({
  tone,
  icon,
  children,
  className,
}: {
  tone: Tone;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  const t = TONES[tone];
  const Icon = icon ?? t.icon;
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-medium', t.text, className)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span>{children}</span>
    </span>
  );
}
