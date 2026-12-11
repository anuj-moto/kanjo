import type { ReactNode } from 'react';
import type { Metadata } from 'next';

// The guest pages sit outside the signed-in app: no shell, no sign-in. Their head never carries the product's name or
// description (the page sets the restaurant's name) and keeps them out of search engines; these defaults are what the
// not-found and error screens show.
export const metadata: Metadata = {
  title: { absolute: 'Menu' },
  description: null,
  applicationName: null,
  appleWebApp: null,
  robots: { index: false, follow: false },
};

export default function GuestLayout({ children }: { children: ReactNode }) {
  // A guest reads a menu on paper: the light sheet, whatever the app's own canvas is.
  return <div className="paper min-h-dvh bg-background">{children}</div>;
}
