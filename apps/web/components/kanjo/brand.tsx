import { cn } from 'cn';
import { PRODUCT_NAME } from '@/lib/brand';
import { MARK, WORDMARK } from './wordmark-paths';
import { Avatar as AvatarRoot, AvatarFallback } from '@/components/ui/avatar';

/**
 * The wordmark: the name drawn in the logo's own face (Outfit: clean, round, geometric), in the colour of the text around it, with
 * the macron of the ō in the brand's blue. `animated` lets it rise into place (the splash). Sized with a text-* class;
 * its capitals stand as tall as capitals of that size would.
 */
export function Wordmark({
  className,
  animated,
  title = PRODUCT_NAME,
}: {
  className?: string;
  animated?: boolean;
  title?: string;
}) {
  return (
    <span
      role="img"
      aria-label={title}
      className={cn(
        'inline-block text-2xl leading-none whitespace-nowrap select-none',
        animated && 'animate-rise',
        className,
      )}
    >
      <svg aria-hidden viewBox={WORDMARK.viewBox} className="block h-[0.91em] w-auto overflow-visible">
        <path d={WORDMARK.letters} fill="currentColor" />
        <path d={WORDMARK.macron} className="fill-wordmark-bar" />
      </svg>
    </span>
  );
}

/** The lockup: the wordmark alone, sized for where it sits. */
export function Lockup({
  size = 'md',
  className,
  tone = 'ink',
}: {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  tone?: 'ink' | 'light';
}) {
  const text = { sm: 'text-[1.875rem]', md: 'text-[2.25rem]', lg: 'text-[3.5rem]' }[size];
  return (
    <Wordmark
      className={cn(text, tone === 'light' ? 'text-white [--wordmark-bar:#5b8cff]' : 'text-foreground', className)}
    />
  );
}

/** The mark as a tile: black, a white k under the blue macron. The app icon is the same picture. */
export function KanjoMark({ size = 'md', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const s = { sm: 'size-8 rounded-md', md: 'size-10 rounded-lg', lg: 'size-14 rounded-xl' }[size];
  return (
    <span aria-hidden className={cn('inline-grid shrink-0 place-items-center bg-black text-white', s, className)}>
      <svg viewBox={`0 0 ${MARK.width} ${MARK.height}`} className="h-[58%] w-auto">
        <path d={MARK.k} fill="currentColor" />
        <path d={MARK.macron} fill="#4c7dff" />
      </svg>
    </span>
  );
}

export function Avatar({
  text,
  muted,
  size = 'md',
  className,
}: {
  text: string;
  muted?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const s = { sm: 'size-8', md: 'size-10', lg: 'size-14' }[size];
  const t = { sm: 'text-xs', md: 'text-sm', lg: 'text-lg' }[size];
  return (
    <AvatarRoot aria-hidden className={cn(s, className)}>
      <AvatarFallback
        className={cn('font-semibold', t, muted ? 'bg-muted text-muted-foreground' : 'bg-mint text-foreground')}
      >
        {text}
      </AvatarFallback>
    </AvatarRoot>
  );
}
