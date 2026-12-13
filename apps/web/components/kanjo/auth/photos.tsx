import type { StaticImageData } from 'next/image';
import lightBulbs from '@/public/photos/light-bulbs.jpg';
import barista from '@/public/photos/barista.jpg';
import vintageTavern from '@/public/photos/vintage-tavern.jpg';

export interface Photo {
  src: StaticImageData;
  position: string;
}

/**
 * The photographs around signing in. Each is CC0 (public domain), from Wikimedia Commons, so none needs a credit on the
 * page; where they came from is kept in public/photos/CREDITS.md.
 */
export const PHOTOS = {
  lamp: { src: lightBulbs, position: '38% 45%' },
  table: { src: vintageTavern, position: '45% 60%' },
  espresso: { src: barista, position: '40% 30%' },
} satisfies Record<string, Photo>;
