'use client';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import type { CSSProperties } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from 'cn';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { NAV_ICON } from './icons';
import { useTabBarHidden } from './shell-context';
import type { IconKey, NavItem, NavSection } from './nav';

export const isCurrent = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

const Count = ({ n, className }: { n: number; className?: string }) => (
  <span aria-label={`${n} waiting`} className={cn('figures grid h-[1.125rem] min-w-[1.125rem] place-items-center rounded-full bg-destructive px-1 text-[0.6875rem] font-bold text-destructive-foreground', className)}>{n}</span>
);

/**
 * One tab: icon over a small, light label, the same size and weight for every tab, so the row reads as even. The selected tab's
 * capsule is drawn by the bar; here it only turns the icon and label white. A waiting item is a small dot on the
 * icon's corner, its count kept for screen readers.
 */
function TabFace({ icon, label, on, badge }: { icon: IconKey; label: string; on: boolean; badge?: number }) {
  const Icon = NAV_ICON[icon];
  return (
    <span className={cn('flex h-full flex-col items-center justify-center gap-[0.3125rem] transition-colors duration-300',
      on ? 'text-selected-foreground' : 'text-foreground [text-shadow:0_1px_1px_rgb(255_255_255/0.6)] dark:[text-shadow:0_1px_2px_rgb(0_0_0/0.45)]')}>
      <span className="relative">
        <Icon aria-hidden className="size-5" strokeWidth={on ? 1.75 : 1.5} />
        {badge ? <span aria-hidden className={cn('absolute -top-0.5 -right-1 size-2 rounded-full bg-destructive ring-2 transition-[box-shadow]', on ? 'ring-selected' : 'ring-[#f7f8f9] dark:ring-[#212326]')} /> : null}
      </span>
      <span className="text-[0.6875rem] leading-none font-light tracking-[0.01em]">{label}</span>
      {badge ? <span className="sr-only">, {badge} waiting</span> : null}
    </span>
  );
}

/** A thin bar over the tab while its screen is still on the way. */
function Pending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden className={cn('pointer-events-none absolute inset-x-6 bottom-1 h-0.5 rounded-full bg-primary opacity-0 transition-opacity', pending && 'opacity-100')} />;
}

/**
 * More: the screens that aren't tabs, under the group of what they're for (the same groups as the sidebar). Each group is
 * its own card with its name above it; a role whose screens all fall in one group gets one card and no names.
 */
function MoreTab({ sections, on }: { sections: NavSection[]; on: boolean }) {
  const path = usePathname();
  const waiting = sections.reduce((t, s) => t + s.items.reduce((n, i) => n + (i.badge ?? 0), 0), 0);
  const named = sections.length > 1;
  return (
    <Drawer>
      <DrawerTrigger asChild>
        <button type="button" className="relative z-10 block h-full w-full rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"><TabFace icon="more" label="More" on={on} {...(waiting ? { badge: waiting } : {})} /></button>
      </DrawerTrigger>
      <DrawerContent>
        <div className="mx-auto w-full max-w-lg">
          <DrawerHeader>
            <DrawerTitle>More</DrawerTitle>
            <DrawerDescription>The rest of your screens, by what they’re for.</DrawerDescription>
          </DrawerHeader>
          <div className="mx-5 mb-6 space-y-5">
            {sections.map((s) => (
              <section key={s.id} aria-labelledby={named ? `more-${s.id}` : undefined}>
                {named ? <h3 id={`more-${s.id}`} className="mb-2 px-1 text-[0.8125rem] font-semibold text-muted-foreground">{s.label}</h3> : null}
                <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                  {s.items.map((item) => {
                    const Icon = NAV_ICON[item.icon];
                    const current = isCurrent(path, item.href);
                    return (
                      <li key={item.href}>
                        <DrawerClose asChild>
                          <Link href={item.href} aria-current={current ? 'page' : undefined}
                            className={cn('flex h-13 items-center gap-3.5 px-3 font-medium transition-colors', current ? 'font-semibold' : 'hover:bg-accent/60')}>
                            <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', current ? 'bg-selected text-selected-foreground' : 'text-muted-foreground')}><Icon aria-hidden className="size-5" /></span>
                            <span className="flex-1">{item.label}</span>
                            {item.badge ? <Count n={item.badge} className="h-5 min-w-5 text-xs" /> : null}
                            <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                          </Link>
                        </DrawerClose>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * Phone navigation: a frosted-glass pill floating just above the bottom edge. The current screen sits in a brand-green
 * capsule with its icon and label in white; the capsule is inset from the bar by the same 6px all round, so its curve
 * echoes the bar's, and it slides to whichever tab is picked. Wide screens use the sidebar instead.
 */
export function TabBar({ tabs, more }: { tabs: NavItem[]; more: NavSection[] }) {
  const path = usePathname();
  const hidden = useTabBarHidden();
  const rest = more.flatMap((s) => s.items);
  if (tabs.length + rest.length < 2) return null;
  const count = tabs.length + (rest.length ? 1 : 0);
  const tab = tabs.findIndex((t) => isCurrent(path, t.href));
  const inMore = rest.some((m) => isCurrent(path, m.href));
  const at = tab >= 0 ? tab : inMore ? count - 1 : -1;
  return (
    <nav aria-label="Main" className={cn('pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+var(--tabbar-gap))] z-40 px-3 lg:hidden', hidden && 'hidden')}>
      <ul className="glass pointer-events-auto relative mx-auto flex h-(--tabbar-h) max-w-md rounded-full p-1.5" style={{ '--n': count, '--i': at } as CSSProperties}>
        {at >= 0 ? (
          <li role="presentation" aria-hidden
            className="pointer-events-none absolute inset-y-1.5 left-1.5 w-[calc((100%-0.75rem)/var(--n))] translate-x-[calc(var(--i)*100%)] rounded-full bg-selected shadow-[0_6px_16px_-8px_rgb(12_59_46/0.7),inset_0_1px_0_rgb(255_255_255/0.14)] motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.3,0.7,0.2,1)]" />
        ) : null}
        {tabs.map((t) => {
          const on = isCurrent(path, t.href);
          return (
            <li key={t.href} className="flex-1">
              <Link href={t.href} aria-current={on ? 'page' : undefined} className="relative z-10 block h-full rounded-full outline-none transition-transform focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-95">
                <TabFace icon={t.icon} label={t.label} on={on} {...(t.badge ? { badge: t.badge } : {})} />
                <Pending />
              </Link>
            </li>
          );
        })}
        {rest.length ? <li className="flex-1"><MoreTab sections={more} on={inMore} /></li> : null}
      </ul>
    </nav>
  );
}
