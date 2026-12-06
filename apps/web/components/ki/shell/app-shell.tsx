import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { Eye } from 'lucide-react';
import { viewAs } from '@/app/actions';
import { askEnabled } from '@/server/ask/run';
import { has, type Viewer } from '@/server/session';
import { AskKi } from '../ask/ask-ki';
import { SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { KiMark } from '../brand';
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
      <form action={viewAs} className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-2 lg:px-8">
        <Eye aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">Viewing as {name}. Read only.</p>
        <input type="hidden" name="personId" value="" />
        <PendingButton size="sm" variant="outline" className="border-warning/40 bg-card text-warning hover:bg-card">Stop</PendingButton>
      </form>
    </div>
  );
}

export async function AppShell({ viewer, badges, children }: { viewer: Viewer & { outlet: { id: string; name: string } }; badges?: Partial<Record<IconKey, number>>; children: ReactNode }) {
  const nav = navFor(viewer, badges);
  const person: ShellPerson = {
    name: plainName(viewer.person.display_name),
    initials: initials(viewer.person.display_name),
    roles: viewer.roles.map((r) => roleLabel(r, viewer.duties)),
  };
  const canViewAs = viewer.canViewAs && !viewer.readOnly;
  // Only the owner and the accountant get the switcher; everyone else sees their outlet's name, nothing to tap.
  const outlets = viewer.canSwitchOutlet ? viewer.outlets : [viewer.outlet];
  const sidebarOpen = (await cookies()).get('sidebar_state')?.value !== 'false';
  // Ask Kanjō is the owner's alone, and only as themselves: never while they view the app as someone else.
  const ask = has(viewer, 'owner') && !viewer.readOnly;
  // The owner, as themselves, can add an outlet from the outlet dropdown.
  const canAddOutlet = viewer.canViewAs && !viewer.readOnly;

  return (
    <ShellProvider>
      <Suspense fallback={null}><NavProgress /></Suspense>
      <SidebarProvider defaultOpen={sidebarOpen} className="min-h-dvh">
        <Sidebar sections={nav.sections} bell={nav.bell} outlet={viewer.outlet} outlets={outlets} canAddOutlet={canAddOutlet} person={person} canViewAs={canViewAs} />
        <div className="flex min-h-dvh min-w-0 flex-1 flex-col bg-background">
          <div className="sticky top-0 z-30 bg-background/85 pt-[env(safe-area-inset-top)] backdrop-blur-xl max-lg:border-b">
            {viewer.readOnly ? <ViewAsBanner name={person.name} /> : null}
            <div className="flex h-(--header-h) items-center justify-between gap-2 px-3 lg:hidden">
              <span className="flex min-w-0 items-center gap-1.5">
                <KiMark size="sm" className="ml-1" />
                <OutletSwitcher outlet={viewer.outlet} outlets={outlets} canAdd={canAddOutlet} />
              </span>
              <span className="flex items-center">
                {ask ? <AskKi key={viewer.outlet.id} outlet={viewer.outlet} enabled={askEnabled()} /> : null}
                <Bell count={badges?.notifications ?? 0} />
                <AccountMenu person={person} outlet={viewer.outlet} canViewAs={canViewAs} />
              </span>
            </div>
            <div className="hidden h-(--header-h) items-center gap-3 px-4 lg:flex">
              <SidebarTrigger className="size-9 text-muted-foreground" />
              <CommandMenu sections={nav.find} />
              <span className="ml-auto flex items-center gap-2">
                {ask ? <AskKi key={viewer.outlet.id} outlet={viewer.outlet} enabled={askEnabled()} wide /> : null}
                <Bell count={badges?.notifications ?? 0} />
              </span>
            </div>
          </div>
          <main className="mx-auto w-full max-w-2xl px-4 pt-5 pb-[calc(var(--tabbar-h)+var(--tabbar-gap)+env(safe-area-inset-bottom)+2rem)] has-[[data-wide]]:max-w-5xl lg:max-w-3xl lg:px-8 lg:pt-4 lg:pb-16 lg:has-[[data-wide]]:max-w-5xl">
            {children}
          </main>
          <TabBar tabs={nav.tabs} more={nav.more} />
        </div>
      </SidebarProvider>
    </ShellProvider>
  );
}
