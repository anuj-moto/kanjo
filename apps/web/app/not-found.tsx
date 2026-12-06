import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { SpotIcon } from '@/components/ki/spot-icon';
import { AuthShell } from '@/components/ki/auth/auth-shell';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <AuthShell>
      <SpotIcon icon={SearchX} className="ml-2" />
      <h1 className="font-display-soft mt-7 text-[2rem] leading-[1.08] font-semibold text-foreground">This page isn&rsquo;t here</h1>
      <p className="mt-2 text-muted-foreground">The address may be old or mistyped. Nothing was changed.</p>
      <Button asChild size="lg" className="mt-8 w-full"><Link href="/">Go to my home screen</Link></Button>
    </AuthShell>
  );
}
