'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from 'cn';
import { PRODUCT_NAME } from '@/lib/brand';
import {
  Sidebar as Rail,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import { KanjoMark, Wordmark } from '../brand';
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
      <SidebarMenuButton
        asChild
        isActive={on}
        tooltip={item.badge ? `${item.label}, ${item.badge} waiting` : item.label}
        className={cn(
          'relative h-9 gap-3 rounded-lg px-3 text-sm font-medium text-sidebar-foreground transition-colors pointer-coarse:h-11',
          'hover:bg-sidebar-accent hover:text-foreground active:bg-sidebar-accent active:text-foreground',
          // Where you are: a soft filled highlight and white text. No edge strip or bar.
          'data-[active=true]:bg-white/[0.08] data-[active=true]:text-sidebar-selected-foreground data-[active=true]:shadow-none',
          'group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-10! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0!',
        )}
      >
        <Link href={item.href} aria-current={on ? 'page' : undefined}>
          <span className="relative">
            <Icon aria-hidden className="size-[1.125rem]" strokeWidth={on ? 2 : 1.6} />
            {item.badge ? (
              <span
                aria-hidden
                className="absolute -top-1 -right-1 hidden size-2 rounded-full bg-gilt ring-2 ring-sidebar group-data-[collapsible=icon]:block"
              />
            ) : null}
          </span>
          <span className="group-data-[collapsible=icon]:hidden">{item.label}</span>
        </Link>
      </SidebarMenuButton>
      {item.badge ? (
        <SidebarMenuBadge
          aria-label={`${item.badge} waiting`}
          className="top-1/2! right-2 h-5 min-w-5 -translate-y-1/2 rounded-full bg-chip px-1.5 text-xs font-semibold text-chip-foreground figures"
        >
          {item.badge}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

/**
 * Tablets and wider: every screen down a navy panel on the left, under the group of what
 * it's for; the wordmark and the outlet at the top, the person at the foot. Folds to icons (the rail, or Ctrl B), where
 * a short rule stands in for each group's name.
 */
export function Sidebar({
  sections,
  outlet,
  outlets,
  canAddOutlet,
  person,
  canViewAs,
}: {
  sections: NavSection[];
  outlet: Place;
  outlets: Place[];
  canAddOutlet: boolean;
  person: ShellPerson;
  canViewAs: boolean;
}) {
  const path = usePathname();
  const named = sections.length > 1;
  return (
    <Rail collapsible="icon" className="on-navy">
      <SidebarHeader className="gap-4 px-3 pt-5 pb-3 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
        <Link
          href="/"
          aria-label={`${PRODUCT_NAME}, home`}
          className="flex h-10 items-center rounded-md px-2.5 outline-none group-data-[collapsible=icon]:px-0 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Wordmark className="text-[1.75rem] text-white group-data-[collapsible=icon]:hidden" />
          <KanjoMark size="md" className="hidden group-data-[collapsible=icon]:inline-grid" />
        </Link>
        <OutletSwitcher outlet={outlet} outlets={outlets} canAdd={canAddOutlet} variant="sidebar" />
      </SidebarHeader>
      <SidebarContent className="pb-4">
        <nav aria-label="Main">
          {sections.map((s, i) => (
            <SidebarGroup
              key={s.id}
              className="px-3 pt-4 pb-0 group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:pt-2"
            >
              {i > 0 ? (
                <div
                  aria-hidden
                  className="mx-auto mb-2 hidden h-px w-6 bg-border group-data-[collapsible=icon]:block"
                />
              ) : null}
              {named ? (
                <SidebarGroupLabel id={`nav-${s.id}`} className="mb-1 h-7 px-3 label-caps text-xs">
                  {s.label}
                </SidebarGroupLabel>
              ) : null}
              <SidebarMenu
                aria-labelledby={named ? `nav-${s.id}` : undefined}
                className="gap-0.5 group-data-[collapsible=icon]:gap-1.5"
              >
                {s.items.map((item) => (
                  <Item key={item.href} item={item} path={path} />
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      <SidebarFooter className="px-3 py-3 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
        <AccountMenu person={person} outlet={outlet} canViewAs={canViewAs} variant="row" />
      </SidebarFooter>
      <SidebarRail />
    </Rail>
  );
}
