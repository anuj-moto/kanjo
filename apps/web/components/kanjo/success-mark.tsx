import { cn } from 'cn';

/** The moment something is done: a circle, and a tick that draws itself. Still for anyone who asked for less motion. */
export function SuccessMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={cn('size-16 text-brand', className)} fill="none">
      <circle cx="32" cy="32" r="29" className="fill-primary-soft motion-safe:animate-pop" />
      <circle cx="32" cy="32" r="29" stroke="currentColor" strokeWidth="3" />
      <path
        d="M20 33l8 8 16-17"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="40"
        className="[--len:40] motion-safe:animate-draw"
      />
    </svg>
  );
}
