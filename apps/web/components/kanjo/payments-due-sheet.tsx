'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Banknote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Money } from './money';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from './responsive-dialog';

/** A supplier bill falling due: who, which bill, how much, and whether it's due today or tomorrow. */
export interface DueSoon {
  documentId: number;
  supplier: string;
  invoiceNo: string | null;
  outstanding: number;
  when: 'today' | 'tomorrow';
}

const SEEN = 'kanjo-payments-due-seen';

/**
 * The one thing that rises by itself: supplier payments due today or tomorrow, so nobody is caught out by a late
 * payment. It shows when Today opens and there are any, once per session for a given set of bills, and has no other
 * way in; the bills are always on the Payments screen and in "Payments due" on Today. The owner pays; the GM sees them too.
 */
export function PaymentsDueSheet({ items, canPay, day }: { items: DueSoon[]; canPay: boolean; day: string }) {
  const [open, setOpen] = useState(false);
  const seen = `${day}:${items
    .map((i) => i.documentId)
    .sort((a, b) => a - b)
    .join(',')}`;
  useEffect(() => {
    let shown: string | null = null;
    try {
      shown = sessionStorage.getItem(SEEN);
    } catch {
      /* private mode: show it */
    }
    if (!items.length || shown === seen) return;
    // Rise once the page has fully loaded and settled: the screen appears first, then the sheet. Opening any sooner marks
    // the rest of the page hidden while parts of it are still hydrating, which React reports as a mismatch.
    let timer = 0;
    const rise = () => {
      timer = window.setTimeout(() => setOpen(true), 500);
    };
    if (document.readyState === 'complete') rise();
    else window.addEventListener('load', rise, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('load', rise);
    };
  }, [seen, items.length]);
  const change = (o: boolean) => {
    setOpen(o);
    if (!o) {
      try {
        sessionStorage.setItem(SEEN, seen);
      } catch {
        /* private mode */
      }
    }
  };
  if (!items.length) return null;

  const today = items.filter((i) => i.when === 'today'),
    tomorrow = items.filter((i) => i.when === 'tomorrow');
  const total = items.reduce((t, i) => t + i.outstanding, 0);
  const title =
    today.length && tomorrow.length
      ? 'Supplier payments due'
      : today.length
        ? 'Supplier payments due today'
        : 'Supplier payments due tomorrow';
  const group = (label: string, rows: DueSoon[]) =>
    rows.length ? (
      <section>
        <h3 className="mb-2 text-sm font-semibold text-muted-foreground">{label}</h3>
        <ul className="divide-y overflow-hidden rounded-2xl bg-card">
          {rows.map((i) => (
            <li key={i.documentId} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{i.supplier}</span>
                {i.invoiceNo ? (
                  <span className="block truncate text-sm text-muted-foreground">{i.invoiceNo}</span>
                ) : null}
              </span>
              <Money kobo={i.outstanding} className="shrink-0 font-semibold" />
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  return (
    <ResponsiveDialog open={open} onOpenChange={change}>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader className="items-start text-left">
            <span className="mb-2 grid size-12 place-items-center rounded-md bg-warning-soft text-warning">
              <Banknote aria-hidden className="size-6" />
            </span>
            <ResponsiveDialogTitle className="text-xl">{title}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              <Money kobo={total} className="font-semibold text-foreground" /> on {items.length}{' '}
              {items.length === 1 ? 'bill' : 'bills'}.{' '}
              {canPay
                ? 'Pay on time and the suppliers keep delivering.'
                : 'The owner pays these; they show on Payments.'}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-4">
            {group('Due today', today)}
            {group('Due tomorrow', tomorrow)}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button asChild size="lg" className="w-full">
              <Link href="/payments" onClick={() => change(false)}>
                {canPay ? 'Pay now' : 'See payments'}
              </Link>
            </Button>
            <Button type="button" variant="secondary" size="lg" className="w-full" onClick={() => change(false)}>
              Later
            </Button>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
