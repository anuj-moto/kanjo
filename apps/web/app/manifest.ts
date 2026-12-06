import type { MetadataRoute } from 'next';
import { PRODUCT_NAME } from '@/lib/brand';

/** Added to a phone's home screen, Kanjō opens on its own, full screen, like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: PRODUCT_NAME,
    short_name: PRODUCT_NAME,
    description: 'Financial control for restaurants: bills, orders, the day’s close and the books',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#f5f6f7', // the launch screen is the page's own grey, like the start screen
    theme_color: '#f5f6f7',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: '/app-icon/192', sizes: '192x192', type: 'image/png' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png' },
      { src: '/app-icon/512?maskable=1', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
