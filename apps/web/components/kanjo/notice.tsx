import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Clock, Info, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

type Tone = 'ok' | 'wait' | 'stop' | 'info' | 'quiet';
// A soft wash of the tone, its icon and words in the tone's ink: the same box as every other message on a screen.
const TONE: Record<Tone, { cls: string; icon: LucideIcon }> = {
  ok: { cls: 'bg-success-soft text-success', icon: CircleCheck },
  wait: { cls: 'bg-warning-soft text-warning', icon: Clock },
  stop: { cls: 'bg-danger-soft text-destructive', icon: CircleAlert },
  info: { cls: 'bg-brand-soft text-brand', icon: Info },
  quiet: { cls: 'bg-muted text-foreground', icon: Info },
};

/** A message in the flow of a screen: an error after a submit, a confirmation, a heads-up. Keeps its live-region role. */
export function Notice({
  tone = 'info',
  title,
  children,
  icon,
  role,
  className,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  icon?: LucideIcon | false;
  role?: 'alert' | 'status';
  className?: string;
}) {
  const t = TONE[tone];
  const Icon = icon === false ? null : (icon ?? t.icon);
  return (
    <Alert
      role={role ?? (tone === 'stop' ? 'alert' : 'status')}
      className={cn('rounded-xl border-0 px-4 py-3', t.cls, className)}
    >
      {Icon ? <Icon aria-hidden /> : null}
      {title ? <AlertTitle className="font-semibold">{title}</AlertTitle> : null}
      {children ? (
        <AlertDescription className={cn('text-current', !title && 'font-medium', title && 'opacity-90')}>
          {children}
        </AlertDescription>
      ) : null}
    </Alert>
  );
}
