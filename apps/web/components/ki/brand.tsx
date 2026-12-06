import { cn } from 'cn';
import { PRODUCT_NAME } from '@/lib/brand';
import { MARK } from './wordmark-paths';
import { Avatar as AvatarRoot, AvatarFallback } from '@/components/ui/avatar';

/**
 * The wordmark: "Kanjō" set in Fraunces, the display face the app loads, soft and bold at its 144pt optical size. The
 * macron of the ō is leaf green, the brand's one flourish, so the letters are set as "Kanjo" and the macron is drawn on
 * its own, where Fraunces puts its own (0.5–0.6em above the baseline), a touch bolder. `animated` lets it drop into
 * place (the splash). Sized with a text-* class; 2.5rem unless told.
 */
export function Wordmark({ className, macronClassName, animated, title = PRODUCT_NAME }: { className?: string; macronClassName?: string; animated?: boolean; title?: string }) {
  return (
    <span role="img" aria-label={title}
      className={cn("font-display inline-block text-[2.5rem] leading-none font-bold tracking-[-0.02em] whitespace-nowrap select-none [font-variation-settings:'SOFT'_100,'opsz'_144]", className)}>
      Kanj<span className="relative">o<span aria-hidden className={cn('absolute top-[0.128em] left-[0.1em] flex h-[0.35em] w-[0.31em] items-end', animated && 'origin-bottom animate-dot')}>
        {/* The box reaches up above the letter, so the drop starts there; the bar sits at its foot. */}
        <span className={cn('h-[0.1em] w-full rounded-full bg-leaf', macronClassName)} />
      </span></span>
    </span>
  );
}

/** The lockup: the wordmark alone, sized for where it sits. */
export function Lockup({ size = 'md', className, tone = 'ink' }: { size?: 'sm' | 'md' | 'lg'; className?: string; tone?: 'ink' | 'light' }) {
  const text = { sm: 'text-[1.875rem]', md: 'text-[2.25rem]', lg: 'text-[3.5rem]' }[size];
  return <Wordmark className={cn(text, tone === 'light' ? 'text-white' : 'text-foreground', className)} />;
}

/** The mark as a tile: forest, a white k under the leaf-green macron. The app icon is the same picture. */
export function KiMark({ size = 'md', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const s = { sm: 'size-8 rounded-[0.6rem]', md: 'size-10 rounded-xl', lg: 'size-14 rounded-2xl' }[size];
  return (
    <span aria-hidden className={cn('inline-grid shrink-0 place-items-center bg-forest text-white', s, className)}>
      <svg viewBox={`0 0 ${MARK.width} ${MARK.height}`} className="h-[62.5%] w-auto">
        <path d={MARK.k} fill="currentColor" />
        <path d={MARK.macron} className="fill-leaf" />
      </svg>
    </span>
  );
}

export function Avatar({ text, muted, size = 'md', className }: { text: string; muted?: boolean; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const s = { sm: 'size-8', md: 'size-10', lg: 'size-14' }[size];
  const t = { sm: 'text-xs', md: 'text-sm', lg: 'text-lg' }[size];
  return (
    <AvatarRoot aria-hidden className={cn(s, className)}>
      <AvatarFallback className={cn('font-semibold', t, muted ? 'bg-muted text-muted-foreground' : 'bg-mint text-foreground')}>{text}</AvatarFallback>
    </AvatarRoot>
  );
}
