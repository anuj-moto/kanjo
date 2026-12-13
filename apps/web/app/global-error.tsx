'use client';
import { fontVariables } from './fonts';
import './globals.css';
import { PRODUCT_NAME } from '@/lib/brand';

/** When even the frame fails to load. Next 16 hands the boundary `retry`. */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en-IN" className={fontVariables}>
      <body className="grid min-h-dvh place-items-center bg-background px-6 text-center">
        <div className="max-w-sm">
          <h1 className="text-2xl font-semibold tracking-tight">{PRODUCT_NAME} didn&rsquo;t load</h1>
          <p className="mt-2 text-muted-foreground">Nothing was changed. Check the connection, then try again.</p>
          <button
            onClick={() => retry()}
            className="mt-8 h-12 w-full rounded-lg bg-primary px-6 font-semibold text-primary-foreground"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
