/**
 * Money is always a whole number of minor units: paise (₹1 = 100 paise). The type keeps its old name, `Kobo`, so
 * nothing that imports it has to change; `Paise` is the same type under its India name.
 * No floating-point number ever holds money in this codebase.
 */
export type Kobo = number & { readonly __kobo: unique symbol };
export type Paise = Kobo;

export function kobo(n: number): Kobo {
  if (!Number.isSafeInteger(n)) throw new Error(`Money must be a whole number of paise, got ${n}`);
  return (n === 0 ? 0 : n) as Kobo; // never -0: an empty balance is plain zero
}

/** Whole rupees to paise. */
export function inr(rupees: number): Kobo {
  if (!Number.isSafeInteger(rupees)) throw new Error(`Whole rupees expected, got ${rupees}`);
  return kobo(rupees * 100);
}

export const ZERO = kobo(0);
export const add = (...xs: Kobo[]): Kobo => kobo(xs.reduce((t, x) => t + x, 0));
export const sub = (a: Kobo, b: Kobo): Kobo => kobo(a - b);
export const sum = (xs: readonly Kobo[]): Kobo => add(...xs);

/** Integer division, rounding half away from zero. The one rounding rule used everywhere. */
export function divRoundHalfUp(a: number, b: number): number {
  if (b === 0) throw new Error('Division by zero');
  const sign = Math.sign(a) * Math.sign(b);
  return sign * Math.floor((2 * Math.abs(a) + Math.abs(b)) / (2 * Math.abs(b)));
}

/** Unit price × quantity (up to 3 decimals, e.g. 4.5 kg), rounded half-up to the paisa. */
export function times(unit: Kobo, qty: number): Kobo {
  const milli = Math.round(qty * 1000);
  return kobo(divRoundHalfUp(unit * milli, 1000));
}

/** part ÷ whole in basis points (1% = 100 bp), rounded half-up. Ratios, never money. */
export const basisPoints = (part: number, whole: number): number => divRoundHalfUp(part * 10000, whole);

/** Indian grouping of a whole-rupee digit string: the last three digits, then pairs ("12345678" → "1,23,45,678"). */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${head},${digits.slice(-3)}`;
}

/** The pieces of an amount as `<Money>` renders them: sign, symbol, grouped rupees, and paise when not zero. */
export function moneyParts(minor: number): { sign: '' | '−'; symbol: '₹'; whole: string; fraction: string } {
  const a = Math.abs(minor);
  const frac = a % 100;
  return {
    sign: minor < 0 ? '−' : '',
    symbol: '₹',
    whole: groupIndian(String(Math.floor(a / 100))),
    fraction: frac ? String(frac).padStart(2, '0') : '',
  };
}

/**
 * An amount short enough for a tile: never more than four digits. Up to ₹9,999 it is the whole rupees (paise rounded
 * away); from there three figures and the Indian unit: ₹68.2K, ₹4.08L, ₹1.28Cr. The exact amount stays one tap away.
 */
export function compactParts(minor: number): {
  sign: '' | '−';
  symbol: '₹';
  number: string;
  unit: '' | 'K' | 'L' | 'Cr';
} {
  const rupees = Math.round(Math.abs(minor) / 100);
  const sign = minor < 0 && rupees ? '−' : '';
  if (rupees < 10_000) return { sign, symbol: '₹', number: groupIndian(String(rupees)), unit: '' };
  const three = (n: number) =>
    (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.?0+$/, (m) =>
      m.startsWith('.') ? '' : m,
    );
  for (const [size, unit, next] of [
    [1_000, 'K', 'L'],
    [100_000, 'L', 'Cr'],
  ] as const) {
    if (rupees < size * 100) {
      const n = three(rupees / size);
      // 99,960 rounds to "100K": say it in the next unit up instead.
      return n === '100' ? { sign, symbol: '₹', number: '1', unit: next } : { sign, symbol: '₹', number: n, unit };
    }
  }
  const cr = rupees / 10_000_000;
  return { sign, symbol: '₹', number: cr >= 100 ? groupIndian(cr.toFixed(0)) : three(cr), unit: 'Cr' };
}
/** ₹1,23,456 or ₹1,23,456.50 (paise only when not zero); a negative is −₹500. Indian (en-IN) grouping. */
export function formatRupees(minor: number): string {
  const p = moneyParts(minor);
  return `${p.sign}${p.symbol}${p.whole}${p.fraction ? '.' + p.fraction : ''}`;
}

/** An amount as a person types it, without the ₹: "4,80,000", "45.50". parseRupees reads it back to the same paise. */
export function plainRupees(minor: number): string {
  const p = moneyParts(minor);
  return `${p.sign === '−' ? '-' : ''}${p.whole}${p.fraction ? '.' + p.fraction : ''}`;
}

/**
 * Parse an amount exactly as printed or typed: "86500", "₹86,500", "Rs. 1,23,456.50", "INR 86 500", "123,456.00".
 * Indian grouping, western grouping or none. Anything ambiguous ("86.500", "86,50", "12.5", "8a500") or negative is
 * refused, never guessed.
 */
export function parseRupees(input: string): Kobo {
  const s = input
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/\s+/g, '');
  const ok =
    /^\d{1,2}(,\d{2})*,\d{3}(\.\d{2})?$/.test(s) || /^\d{1,3}(,\d{3})+(\.\d{2})?$/.test(s) || /^\d+(\.\d{2})?$/.test(s);
  if (!ok) throw new Error(`Unclear amount: "${input}"`);
  const [whole = '0', frac = '00'] = s.replace(/,/g, '').split('.');
  return kobo(Number(whole) * 100 + Number(frac));
}

/**
 * Chart axes: ₹950, ₹12.5K, ₹1.2L (lakh), ₹3.4Cr (crore). At most one decimal, a trailing ".0" dropped. A value that
 * rounds up to the next unit shows in the next tier: ₹999.50 is ₹1K, ₹99,999 is ₹1L.
 */
export function compactRupees(minor: number): string {
  const sign = minor < 0 ? '−' : '';
  const rupees = Math.abs(minor) / 100;
  const one = (x: number) => Math.round(x * 10) / 10;
  if (Math.round(rupees) < 1000) return `${sign}₹${Math.round(rupees)}`;
  if (one(rupees / 1000) < 100) return `${sign}₹${one(rupees / 1000)}K`;
  if (one(rupees / 100_000) < 100) return `${sign}₹${one(rupees / 100_000)}L`;
  return `${sign}₹${one(rupees / 10_000_000)}Cr`;
}
