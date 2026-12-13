import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import Link from 'next/link';
import { PRODUCT_NAME } from '@/lib/brand';
import { Eye } from 'lucide-react';
import { viewAs } from '@/app/actions';
import { askEnabled } from '@/server/ask/run';
import { has, type Viewer } from '@/server/session';
import { AskKanjo } from '../ask/ask-kanjo';
import { Wordmark } from '../brand';
import { initials, plainName, roleLabel } from '../format';
import { PendingButton } from '../pending-button';
import { AccountMenu } from './account-menu';
import { Bell } from './bell';
import { CommandMenu } from './command-menu';
import { NavProgress } from './nav-progress';
import { Suspense } from 'react';
import { navFor, type IconKey } from './nav';
import { OutletSwitcher } from './outlet-switcher';
import { ShellProvider } from './shell-context';
import { Sidebar } from './sidebar';
import { TabBar } from './tab-bar';
import type { ShellPerson } from './types';

/** While the owner views as someone, every screen says so, and one tap ends it. */
function ViewAsBanner({ name }: { name: string }) {
  return (
    <div className="border-b border-warning/25 bg-warning-soft text-warning">
      <form action={viewAs} className="mx-auto flex max-w-[92rem] items-center gap-3 px-4 py-2 lg:px-10">
        <Eye aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">Viewing as {name}. Read only.</p>
        <input type="hidden" name="personId" value="" />
        <PendingButton size="sm" variant="outline" className="border-warning/40 text-warning hover:bg-warning-soft">
          Stop
        </PendingButton>
      </form>
    </div>
  );
}

export async function AppShell({
  viewer,
  badges,
  children,
}: {
  viewer: Viewer & { outlet: { id: string; name: string } };
  badges?: Partial<Record<IconKey, number>>;
  children: ReactNode;
}) {
  const nav = navFor(viewer, badges);
  const person: ShellPerson = {
    name: plainName(viewer.person.display_name),
    initials: initials(viewer.person.display_name),
    roles: viewer.roles.map((r) => roleLabel(r, viewer.duties)),
  };
  const canViewAs = viewer.canViewAs && !viewer.readOnly;
  // Only the owner and the accountant get the switcher; everyone else sees their outlet's name, nothing to tap.
  const outlets = viewer.canSwitchOutlet ? viewer.outlets : [viewer.outlet];
  // Ask Kanjō is the owner's alone, and only as themselves: never while they view the app as someone else.
  const canAsk = has(viewer, 'owner') && !viewer.readOnly;
  // The owner, as themselves, can add an outlet from the outlet dropdown.
  const canAddOutlet = viewer.canViewAs && !viewer.readOnly;
  // The side panel remembers being folded to icons.
  const sidebarOpen = (await cookies()).get('sidebar_state')?.value !== 'false';

  const ask = (wide?: boolean) =>
    canAsk ? (
      <AskKanjo key={viewer.outlet.id} outlet={viewer.outlet} enabled={askEnabled()} {...(wide ? { wide } : {})} />
    ) : null;

  return (
    <ShellProvider>
      <Suspense fallback={null}>
        <NavProgress />
      </Suspense>
      <SidebarProvider defaultOpen={sidebarOpen} className="min-h-dvh">
        <Sidebar
          sections={nav.sections}
          outlet={viewer.outlet}
          outlets={outlets}
          canAddOutlet={canAddOutlet}
          person={person}
          canViewAs={canViewAs}
        />
        {/* The page beside the side panel: a quiet bar across the top, part of the page, the screen under it. */}
        <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
          {/* One header. On a phone it holds the wordmark row and the outlet row on one sheet of glass; on scroll the
              wordmark row slides away (the negative top) and the outlet row stays. */}
          <header className="sticky top-[calc(0.5rem-var(--header-h))] z-30 border-b bg-background/60 pt-[env(safe-area-inset-top)] backdrop-blur-2xl backdrop-saturate-150 md:top-0 md:bg-background/55">
            {/* A phone: the wordmark, then asking, the bell and the account; the outlet sits under this bar. */}
            <div className="header-away flex h-(--header-h) items-center justify-between gap-2 pr-1.5 pl-4 md:hidden">
              <span className="flex min-w-0 items-center gap-2">
                <Link href="/" aria-label={`${PRODUCT_NAME}, home`} className="shrink-0 rounded-md">
                  <Wordmark className="text-[1.5rem]" />
                </Link>
              </span>
              <span className="flex items-center">
                {ask()}
                <Bell count={badges?.notifications ?? 0} />
                <AccountMenu person={person} outlet={viewer.outlet} canViewAs={canViewAs} />
              </span>
            </div>
            {/* A tablet or wider: the side panel is the way around; this bar folds it, finds a screen, asks, and rings. */}
            <div className="hidden h-(--header-h) items-center gap-2 px-4 md:flex lg:px-6">
              <SidebarTrigger className="size-9 rounded-md text-muted-foreground hover:text-foreground" />
              <CommandMenu sections={nav.find} />
              <span className="ml-auto flex items-center gap-1.5">
                {ask(true)}
                <Bell count={badges?.notifications ?? 0} />
              </span>
            </div>
            {viewer.readOnly ? <ViewAsBanner name={person.name} /> : null}
            {/* A phone: which outlet this is, its name over where it is. */}
            <div className="px-5 pb-2 md:hidden">
              <div className="flex overflow-hidden rounded-xl border">
                <OutletSwitcher
                  variant="bar"
                  outlet={viewer.outlet}
                  outlets={outlets}
                  canAdd={canAddOutlet}
                  className="min-w-0 flex-1 border-0"
                />
                {/* A screen may put a control of its own here (Today's day). */}
                <div
                  id="outlet-bar-slot"
                  className="shrink-0 empty:hidden [&:not(:empty)]:w-[6.75rem] [&:not(:empty)]:border-l"
                />
              </div>
            </div>
          </header>
          <main className="mx-auto w-full max-w-2xl px-5 pt-3 pb-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+2rem)] has-[[data-wide]]:max-w-5xl md:px-8 md:pt-6 md:pb-16 lg:max-w-3xl lg:px-8 lg:pt-4 lg:has-[[data-wide]]:max-w-6xl">
            {children}
          </main>
          <TabBar tabs={nav.tabs} more={nav.more} />
        </div>
      </SidebarProvider>
    </ShellProvider>
  );
}
