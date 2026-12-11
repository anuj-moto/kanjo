/** GST on restaurant service: the services accounting code every bill carries. */
export const SAC = '996331';

/** A rate in basis points as a percentage: 250 → "2.5%". */
export const percent = (bp: number) => `${(bp / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
