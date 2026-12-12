import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { SpotIcon } from '@/components/kanjo/spot-icon';
import { AuthShell } from '@/components/kanjo/auth/auth-shell';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <AuthShell>
      <SpotIcon icon={SearchX} className="ml-2" />
      <h1 className="mt-7 font-title text-xl font-semibold text-foreground">This page isn&rsquo;t here</h1>
      <p className="mt-2 text-muted-foreground">The address may be old or mistyped. Nothing was changed.</p>
      <Button asChild size="lg" className="mt-8 w-full">
        <Link href="/">Go to my home screen</Link>
      </Button>
    </AuthShell>
  );
}
