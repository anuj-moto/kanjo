import { Fraunces, Geist, Inter } from 'next/font/google';

// Geist sets the app. It has no rupee sign, so Inter sits right behind it in globals.css and draws the ₹ (and any
// other glyph Geist lacks); Inter is fetched only for those glyphs (no preload, split by unicode range). Fraunces, soft
// and at its display size, draws the Kanjō wordmark on every screen, so it is preloaded, and a few welcoming words (the
// welcome and sign-in headlines); it never sets an amount. One definition, used by the root layout and the global error
// page alike.
export const geist = Geist({ subsets: ['latin', 'latin-ext'], variable: '--font-geist', display: 'swap' });
export const inter = Inter({ subsets: ['latin', 'latin-ext'], variable: '--font-inter', display: 'swap', preload: false });
export const fraunces = Fraunces({ subsets: ['latin'], variable: '--font-fraunces', display: 'swap', axes: ['SOFT', 'opsz'], preload: true });
export const fontVariables = `${geist.variable} ${inter.variable} ${fraunces.variable}`;
