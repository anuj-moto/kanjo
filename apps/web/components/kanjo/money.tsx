import { compactParts, formatRupees, moneyParts } from '@kanjo/core';
import { cn } from 'cn';

type Variant = 'inline' | 'stat' | 'hero';
const SIZE: Record<Variant, string> = {
  inline: '',
  stat: 'font-display text-2xl font-semibold',
  hero: 'font-display text-[1.75rem] font-semibold',
};

/**
 * An amount in rupees with Indian grouping (₹1,23,456.50), figures aligned. `kobo` is the amount in paise, the minor
 * unit (the prop keeps its old name). In the larger sizes the figure is set light, so its size leads, not its weight,
 * and the ₹ and any paise sit smaller and lighter still, the way a private bank sets a balance. Negative amounts turn red unless `plain` (e.g. on a coloured card).
 */
export function Money({
  kobo,
  variant = 'inline',
  plain = false,
  compact = false,
  className,
}: {
  kobo: number;
  variant?: Variant;
  plain?: boolean;
  /** For a tile: at most four digits (₹68.2K, ₹4.08L); the exact amount is its title. */ compact?: boolean;
  className?: string;
}) {
  const { sign, symbol, whole, fraction } = moneyParts(kobo);
  const big = variant !== 'inline';
  const short = compact ? compactParts(kobo) : null;
  if (short?.unit) {
    return (
      <span
        title={formatRupees(kobo)}
        className={cn('whitespace-nowrap figures', SIZE[variant], kobo < 0 && !plain && 'text-destructive', className)}
      >
        {short.sign}
        <span className={big ? 'mr-0.5 align-[0.12em] text-[0.6em] font-normal opacity-55' : undefined}>
          {short.symbol}
        </span>
        {short.number}
        <span className={big ? 'ml-px text-[0.6em] font-medium opacity-70' : undefined}>{short.unit}</span>
        <span className="sr-only"> ({formatRupees(kobo)})</span>
      </span>
    );
  }
  return (
    <span
      className={cn('whitespace-nowrap figures', SIZE[variant], kobo < 0 && !plain && 'text-destructive', className)}
    >
      {sign}
      <span className={big ? 'mr-0.5 align-[0.12em] text-[0.6em] font-normal opacity-55' : undefined}>{symbol}</span>
      {short ? short.number : whole}
      {fraction && !short ? (
        <span className={big ? 'text-[0.55em] font-normal opacity-55' : undefined}>.{fraction}</span>
      ) : null}
    </span>
  );
}
