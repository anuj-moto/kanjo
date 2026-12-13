'use client';
import { useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * A temporary PIN, on screen this once: it lives only in this page's memory, never in a link or in storage, and is gone
 * when the admin leaves the page. The database keeps only its hash.
 */
export function TemporaryPin({ pin, owner, phone }: { pin: string; owner: string; phone: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard: they read it off the screen */
    }
  };
  return (
    <div role="status" className="rounded-2xl border border-success/20 bg-success-soft p-5">
      <p className="flex items-center gap-2 text-sm font-semibold text-success">
        <KeyRound aria-hidden className="size-4" />
        Temporary PIN for {owner}
      </p>
      <p className="mt-3 text-[2.5rem] leading-none font-bold tracking-[0.18em] text-foreground figures">
        <span aria-hidden>
          {pin.slice(0, 3)} {pin.slice(3)}
        </span>
        {/* Read out digit by digit, not as two numbers. */}
        <span className="sr-only">PIN {pin.split('').join(' ')}</span>
      </p>
      <p className="mt-4 text-[0.9375rem] text-foreground">
        Share it with the owner; they choose their own at first sign-in. They sign in with{' '}
        <span className="font-semibold whitespace-nowrap figures">{phone}</span>.
      </p>
      <p className="mt-1.5 text-sm text-muted-foreground">
        It’s shown only this once. If it gets lost, give them a new one from the business’s page.
      </p>
      <Button type="button" variant="outline" size="sm" className="mt-4" onClick={copy}>
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy the PIN'}
      </Button>
    </div>
  );
}
