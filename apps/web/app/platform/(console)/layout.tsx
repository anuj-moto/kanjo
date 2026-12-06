import type { ReactNode } from 'react';
import Link from 'next/link';
import { LogOut } from 'lucide-react';
import { Lockup } from '@/components/ki/brand';
import { plainName } from '@/components/ki/format';
import { PendingButton } from '@/components/ki/pending-button';
import { PRODUCT_NAME } from '@/lib/brand';
import { requirePlatformAdmin } from '@/server/platform/session';
import { platformSignOut } from '../actions';

export const metadata = { title: { default: 'Platform', template: `%s · ${PRODUCT_NAME} platform` } };

/**
 * The console's frame: the wordmark marked "Platform", who is signed in, and sign out. Each page checks the platform
 * admin again itself (a layout doesn't run again on every navigation).
 */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const admin = await requirePlatformAdmin();
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-20 border-b bg-card/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/platform" className="flex min-w-0 items-center gap-2.5 rounded-md">
            <Lockup size="sm" />
            <span className="rounded-md bg-forest px-2 py-0.5 text-xs font-semibold tracking-wide text-white uppercase">Platform</span>
          </Link>
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden truncate text-sm text-muted-foreground sm:inline">{plainName(admin.name)}</span>
            <form action={platformSignOut}>
              <PendingButton variant="ghost" size="sm"><LogOut aria-hidden />Sign out</PendingButton>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 pt-8 pb-[calc(env(safe-area-inset-bottom)+4rem)] sm:px-6">{children}</main>
    </div>
  );
}
