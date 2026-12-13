import { SearchX } from 'lucide-react';
import Link from 'next/link';

import { EmptyState } from '@/components/kanjo/primitives';
import { Button } from '@/components/ui/button';

/** Inside the console: a business that doesn't exist (an old or mistyped link). Shown in the console's frame. */
export default function ConsoleNotFound() {
  return (
    <EmptyState
      icon={SearchX}
      title="No such business"
      action={
        <Button asChild variant="outline">
          <Link href="/platform">Back to businesses</Link>
        </Button>
      }
    >
      The link may be old or mistyped. Nothing was changed.
    </EmptyState>
  );
}
