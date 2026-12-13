'use client';
import { CloudOff } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/kanjo/primitives';

/** Next 16 hands an error boundary `error` and `retry` (the docs bundled in node_modules/next). */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    error instanceof Error && 'digest' in error ? String((error as Error & { digest?: string }).digest ?? '') : '';
  return (
    <EmptyState
      icon={CloudOff}
      title="This screen didn’t load"
      action={
        <div className="flex w-full max-w-xs flex-col gap-2">
          <Button size="lg" onClick={() => retry()}>
            Try again
          </Button>
          <Button size="lg" variant="outline" asChild>
            <Link href="/">Go to my home screen</Link>
          </Button>
          {digest ? <p className="mt-2 text-xs text-muted-foreground">Reference {digest}</p> : null}
        </div>
      }
    >
      Nothing was changed. Check the connection, then try again.
    </EmptyState>
  );
}
