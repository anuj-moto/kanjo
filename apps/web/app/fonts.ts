import { Outfit } from 'next/font/google';

// Outfit, the logo's face, for everything: body, titles and the large figures. It draws ₹ itself.
export const outfit = Outfit({ subsets: ['latin', 'latin-ext'], variable: '--font-outfit', display: 'swap' });
export const fontVariables = outfit.variable;
