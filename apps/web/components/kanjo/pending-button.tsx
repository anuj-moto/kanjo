'use client';
import type { ComponentProps, ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

/** A submit button that shows its form is on its way, so nobody taps twice. */
export function PendingButton({
  children,
  pendingText,
  ...props
}: ComponentProps<typeof Button> & { pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" {...props} disabled={pending || props.disabled} aria-busy={pending}>
      {pending ? (
        <>
          <Spinner aria-hidden />
          {pendingText ?? children}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

/** For a whole tappable card that submits a form: shows a spinner in place of its trailing icon. */
export function PendingIndicator({ idle }: { idle: ReactNode }) {
  const { pending } = useFormStatus();
  return pending ? <Spinner aria-label="Working" className="size-5 text-muted-foreground" /> : <>{idle}</>;
}
