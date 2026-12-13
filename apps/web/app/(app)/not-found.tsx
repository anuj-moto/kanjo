import { SearchX } from 'lucide-react';
import Link from 'next/link';

import { EmptyState } from '@/components/kanjo/primitives';
import { Button } from '@/components/ui/button';

/** Inside the app: a record that doesn't exist, or one this person may not see. */
export default function NotFoundHere() {
  return (
    <EmptyState
      icon={SearchX}
      title="Nothing to show here"
      action={
        <Button asChild variant="outline">
          <Link href="/">Go to my home screen</Link>
        </Button>
      }
    >
      It may have been removed, or it isn&rsquo;t one you can open.
    </EmptyState>
  );
}
