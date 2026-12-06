'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from 'cn';
import {
  Sidebar as Rail, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarRail,
} from '@/components/ui/sidebar';
import { KiMark, Lockup } from '../brand';
import { AccountMenu } from './account-menu';
import { NAV_ICON } from './icons';
import { OutletSwitcher } from './outlet-switcher';
import { isCurrent } from './tab-bar';
import type { NavItem, NavSection } from './nav';
import type { Place, ShellPerson } from './types';

function Item({ item, path }: { item: NavItem; path: string }) {
  const Icon = NAV_ICON[item.icon];
  const on = isCurrent(path, item.href);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={on} tooltip={item.badge ? `${item.label}, ${item.badge} waiting` : item.label}
        className="h-10 gap-3 rounded-xl px-2.5 text-[0.9375rem] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-selected data-[active=true]:font-semibold data-[active=true]:text-sidebar-selected-foreground group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-10! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-full group-data-[collapsible=icon]:p-0!">
        <Link href={item.href} aria-current={on ? 'page' : undefined}>
          <span className="relative">
            <Icon aria-hidden className={cn('size-[1.125rem]', on && 'text-sidebar-selected-foreground')} strokeWidth={on ? 2.25 : 1.9} />
            {item.badge ? <span aria-hidden className="absolute -top-1 -right-1 hidden size-2 rounded-full bg-destructive ring-2 ring-sidebar group-data-[collapsible=icon]:block" /> : null}
          </span>
          <span className="group-data-[collapsible=icon]:hidden">{item.label}</span>
        </Link>
      </SidebarMenuButton>
      {item.badge ? <SidebarMenuBadge aria-label={`${item.badge} waiting`} className="figures top-2.5 rounded-full bg-destructive px-1.5 text-[0.6875rem] font-bold text-destructive-foreground peer-data-[active=true]/menu-button:text-destructive-foreground">{item.badge}</SidebarMenuBadge> : null}
    </SidebarMenuItem>
  );
}

/**
 * Wide screens: every destination down the left under the group of what it's for, the outlet at the top, the person at
 * the foot. Folds to icons, where a short rule stands in for each group's name.
 */
export function Sidebar({ sections, bell, outlet, outlets, canAddOutlet, person, canViewAs }: { sections: NavSection[]; bell: NavItem; outlet: Place; outlets: Place[]; canAddOutlet: boolean; person: ShellPerson; canViewAs: boolean }) {
  const path = usePathname();
  const named = sections.length > 1;
  return (
    <Rail collapsible="icon">
      <SidebarHeader className="gap-3 px-3 pt-4 group-data-[collapsible=icon]:items-center">
        <div className="flex h-10 items-center px-1 group-data-[collapsible=icon]:px-0">
          <Lockup size="sm" className="group-data-[collapsible=icon]:hidden" />
          <KiMark size="md" className="hidden group-data-[collapsible=icon]:inline-grid" />
        </div>
        <OutletSwitcher outlet={outlet} outlets={outlets} canAdd={canAddOutlet} variant="sidebar" />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main">
          {sections.map((s, i) => (
            <SidebarGroup key={s.id} className="px-3 py-1.5 group-data-[collapsible=icon]:px-0">
              {i > 0 ? <div aria-hidden className="mx-auto mb-2.5 hidden h-px w-6 bg-sidebar-border group-data-[collapsible=icon]:block" /> : null}
              {named ? <SidebarGroupLabel id={`nav-${s.id}`} className="px-2.5 text-[0.8125rem] font-semibold text-muted-foreground">{s.label}</SidebarGroupLabel> : null}
              <SidebarMenu aria-labelledby={named ? `nav-${s.id}` : undefined} className="gap-0.5 group-data-[collapsible=icon]:gap-1.5">
                {s.items.map((item) => <Item key={item.href} item={item} path={path} />)}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      <SidebarFooter className="gap-1.5 px-3 pb-4 group-data-[collapsible=icon]:items-center">
        <SidebarMenu><Item item={bell} path={path} /></SidebarMenu>
        <AccountMenu person={person} outlet={outlet} canViewAs={canViewAs} variant="row" />
      </SidebarFooter>
      <SidebarRail />
    </Rail>
  );
}
