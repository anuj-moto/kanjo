import { moneyParts } from '@ki/core';
import { cn } from 'cn';

type Variant = 'inline' | 'stat' | 'hero';
const SIZE: Record<Variant, string> = {
  inline: '',
  stat: 'text-[1.5rem] leading-8 font-bold tracking-[-0.025em]',
  hero: 'text-5xl font-bold tracking-[-0.04em]',
};

/**
 * An amount in rupees with Indian grouping (₹1,23,456.50), figures aligned. `kobo` is the amount in paise, the minor
 * unit (the prop keeps its old name). In the larger sizes the ₹ and any paise sit smaller and lighter, the way banking
 * apps set a balance. Negative amounts turn red unless `plain` (e.g. on a coloured card).
 */
export function Money({ kobo, variant = 'inline', plain = false, className }: { kobo: number; variant?: Variant; plain?: boolean; className?: string }) {
  const { sign, symbol, whole, fraction } = moneyParts(kobo);
  const big = variant !== 'inline';
  return (
    <span className={cn('figures whitespace-nowrap', SIZE[variant], kobo < 0 && !plain && 'text-destructive', className)}>
      {sign}
      <span className={big ? 'mr-0.5 align-[0.12em] text-[0.6em] font-medium opacity-55' : undefined}>{symbol}</span>
      {whole}
      {fraction ? <span className={big ? 'text-[0.55em] font-medium opacity-55' : undefined}>.{fraction}</span> : null}
    </span>
  );
}
