'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ChevronLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';

// The QR sheet stands on its own, without the app around it: it is lifted out to the page's body, covers the screen as
// a preview of the A4 pages, and is all that prints. Black on white whatever the app's theme, so the codes scan.
const CSS = `
@page { size: A4; margin: 0; }
.kanjo-print-page {
  box-sizing: border-box; width: 210mm; height: 296.5mm; overflow: hidden; padding: 10mm;
  display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: repeat(3, 1fr); gap: 0;
  background: #fff; color: #000; break-after: page; page-break-after: always;
}
.kanjo-print-page:last-child { break-after: auto; page-break-after: auto; }
.kanjo-print-cell {
  box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3mm;
  padding: 5mm; border: 0.3mm dashed #9ca3af; text-align: center; overflow: hidden;
}
.kanjo-print-name { font-size: 15pt; font-weight: 700; line-height: 1.15; max-width: 85mm; overflow-wrap: anywhere; }
.kanjo-print-qr { width: 52mm; height: 52mm; }
.kanjo-print-table { font-size: 24pt; font-weight: 800; line-height: 1; letter-spacing: -0.01em; }
.kanjo-print-line { font-size: 11pt; line-height: 1.2; }
@media screen {
  .kanjo-print-page { margin: 0 auto 8mm; box-shadow: 0 1px 6px rgb(0 0 0 / 0.18); }
}
@media print {
  html, body { background: #fff !important; }
  body > *:not(.kanjo-print-root) { display: none !important; }
  .kanjo-print-root { position: static !important; inset: auto !important; overflow: visible !important; background: #fff !important; padding: 0 !important; }
  .kanjo-print-toolbar { display: none !important; }
}
`;

/** Puts the sheet over the whole screen, with Back and Print above it; only the sheet's pages print. */
export function PrintSheet({ count, children }: { count: number; children: ReactNode }) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setBody(document.body);
  }, []);
  if (!body) return <p className="text-muted-foreground">Preparing the sheet…</p>;
  return createPortal(
    <div className="kanjo-print-root fixed inset-0 z-[100] overflow-y-auto bg-[#e5e7eb] pb-8 text-black">
      <style>{CSS}</style>
      <div className="kanjo-print-toolbar sticky top-0 z-10 mb-6 flex items-center gap-3 border-b bg-white px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <Button asChild variant="ghost" className="text-black hover:bg-black/5">
          <Link href="/tables">
            <ChevronLeft aria-hidden />
            Tables
          </Link>
        </Button>
        <p className="min-w-0 flex-1 truncate text-sm text-neutral-600">
          {count === 1 ? '1 code' : `${count} codes`}, six to an A4 page
        </p>
        <Button onClick={() => window.print()}>
          <Printer aria-hidden />
          Print
        </Button>
      </div>
      {children}
    </div>,
    body,
  );
}
