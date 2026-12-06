'use client';
import { useTransition } from 'react';
import Link from 'next/link';
import { ChevronRight, ChevronsUpDown, Eye, KeyRound, LogOut, Palette } from 'lucide-react';
import { useTheme } from 'next-themes';
import { signOut } from '@/app/actions';
import { Badge } from '@/components/ui/badge';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { Avatar } from '../brand';
import { PendingIndicator } from '../pending-button';
import { THEMES, ThemeChoice, useMounted } from '../theme-choice';
import type { Place, ShellPerson } from './types';

const rowLink = 'flex h-14 items-center gap-3 rounded-xl border px-4 font-medium transition-colors hover:bg-accent/60';

/**
 * Who is signed in, and what they can do about it: their account and PIN, how the app looks, view as someone (the owner),
 * sign out. A sheet from the avatar on a phone; a menu at the foot of the sidebar on a wide screen.
 */
export function AccountMenu({ person, outlet, canViewAs, variant = 'avatar' }: { person: ShellPerson; outlet: Place; canViewAs: boolean; variant?: 'avatar' | 'row' }) {
  if (variant === 'row') return <SidebarAccount person={person} outlet={outlet} canViewAs={canViewAs} />;
  return (
    <Drawer>
      <DrawerTrigger asChild>
        <button type="button" aria-label={`Account: ${person.name}`} className="grid size-11 place-items-center rounded-full transition-colors hover:bg-accent">
          <Avatar text={person.initials} size="sm" />
        </button>
      </DrawerTrigger>
      <DrawerContent>
        <div className="mx-auto w-full max-w-lg">
          <DrawerHeader className="items-center pt-5 text-center">
            <Avatar text={person.initials} size="lg" />
            <DrawerTitle className="mt-2">{person.name}</DrawerTitle>
            <DrawerDescription>{outlet.name}</DrawerDescription>
            <div className="mt-1 flex flex-wrap justify-center gap-1.5">
              {person.roles.map((r) => <Badge key={r} variant="muted">{r}</Badge>)}
            </div>
          </DrawerHeader>
          <div className="space-y-2 px-5 pt-3 pb-6">
            <DrawerClose asChild>
              <Link href="/account" className={rowLink}>
                <KeyRound aria-hidden className="size-5 text-muted-foreground" />
                <span className="flex-1">My account and PIN</span>
                <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
              </Link>
            </DrawerClose>
            {canViewAs ? (
              <DrawerClose asChild>
                <Link href="/view-as" className={rowLink}>
                  <Eye aria-hidden className="size-5 text-muted-foreground" />
                  <span className="flex-1">View the app as someone else</span>
                  <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                </Link>
              </DrawerClose>
            ) : null}
            <div className="pt-2">
              <p className="mb-2 px-1 text-sm font-medium text-muted-foreground">Appearance</p>
              <ThemeChoice />
            </div>
            <form action={signOut} className="pt-2">
              <button className="flex h-14 w-full items-center gap-3 rounded-xl border px-4 text-left font-medium text-destructive transition-colors hover:bg-danger-soft">
                <LogOut aria-hidden className="size-5" />
                <span className="flex-1">Sign out</span>
                <PendingIndicator idle={null} />
              </button>
            </form>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

function SidebarAccount({ person, outlet, canViewAs }: { person: ShellPerson; outlet: Place; canViewAs: boolean }) {
  const { theme, setTheme } = useTheme();
  const mounted = useMounted();
  const [leaving, start] = useTransition();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-12 w-full items-center gap-2.5 rounded-lg px-1.5 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/40 group-data-[collapsible=icon]:size-10 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-full group-data-[collapsible=icon]:p-0">
        <Avatar text={person.initials} size="sm" className="group-data-[collapsible=icon]:size-10" />
        <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <span className="block truncate text-sm font-semibold text-sidebar-accent-foreground">{person.name}</span>
          <span className="block truncate text-xs text-sidebar-foreground/75">{person.roles.join(', ')}</span>
        </span>
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-sidebar-foreground/70 group-data-[collapsible=icon]:hidden" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate text-sm font-semibold">{person.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{outlet.name}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem asChild><Link href="/account"><KeyRound aria-hidden />My account and PIN</Link></DropdownMenuItem>
          {canViewAs ? <DropdownMenuItem asChild><Link href="/view-as"><Eye aria-hidden />View the app as someone else</Link></DropdownMenuItem> : null}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><Palette aria-hidden className="size-4 text-muted-foreground" />Appearance</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={mounted ? theme ?? 'system' : ''} onValueChange={setTheme}>
                {THEMES.map((t) => <DropdownMenuRadioItem key={t.value} value={t.value}>{t.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={leaving} onSelect={(e) => { e.preventDefault(); start(() => signOut()); }}>
          {leaving ? <Spinner /> : <LogOut aria-hidden />}Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
