'use client';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import type { CSSProperties } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from 'cn';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer';
import { NAV_ICON } from './icons';
import { useTabBarHidden } from './shell-context';
import type { IconKey, NavItem, NavSection } from './nav';

export const isCurrent = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

/** A waiting count on the page: white figures on ink, its meaning spelled out for screen readers. */
const Count = ({ n, className }: { n: number; className?: string }) => (
  <span
    className={cn(
      'grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground figures',
      className,
    )}
  >
    <span aria-hidden>{n}</span>
    <span className="sr-only">, {n} waiting</span>
  </span>
);

/**
 * One tab on the dock: a fine icon over a small label, the same size for every tab so the row reads as even. The current
 * one is ink (a soft pill behind it is drawn by the dock); the rest are muted. A waiting item is an ink dot on the
 * icon's corner, its count kept for screen readers.
 */
function TabFace({ icon, label, on, badge }: { icon: IconKey; label: string; on: boolean; badge?: number }) {
  const Icon = NAV_ICON[icon];
  return (
    <span
      className={cn(
        'flex h-full flex-col items-center justify-center gap-1 transition-colors duration-200',
        on ? 'text-foreground' : 'text-tab-inactive',
      )}
    >
      <span className="relative">
        <Icon aria-hidden className="size-[1.375rem]" strokeWidth={on ? 1.9 : 1.5} />
        {badge ? (
          <span
            aria-hidden
            className="absolute -top-0.5 -right-1 size-2 rounded-full bg-brand ring-2 ring-background"
          />
        ) : null}
      </span>
      <span className={cn('text-xs leading-none', on ? 'font-semibold' : 'font-medium')}>{label}</span>
      {badge ? <span className="sr-only">, {badge} waiting</span> : null}
    </span>
  );
}

/** A thin ink line along the tab's foot while its screen is still on the way. */
function Pending() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-x-7 bottom-1 h-0.5 rounded-full bg-primary opacity-0 transition-opacity',
        pending && 'opacity-100',
      )}
    />
  );
}

/**
 * More: the screens that aren't tabs, under the group of what they're for (the same groups as All screens on a wide
 * screen), as ruled lists on the sheet; a role whose screens all fall in one group gets one list and no names.
 */
function MoreTab({ sections, on }: { sections: NavSection[]; on: boolean }) {
  const path = usePathname();
  const waiting = sections.reduce((t, s) => t + s.items.reduce((n, i) => n + (i.badge ?? 0), 0), 0);
  const named = sections.length > 1;
  return (
    <Drawer>
      <DrawerTrigger asChild>
        <button
          type="button"
          className="relative z-10 block h-full w-full rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <TabFace icon="more" label="More" on={on} {...(waiting ? { badge: waiting } : {})} />
        </button>
      </DrawerTrigger>
      <DrawerContent>
        <div className="mx-auto w-full max-w-lg overflow-y-auto">
          <DrawerHeader>
            <DrawerTitle>More</DrawerTitle>
            <DrawerDescription>The rest of your screens, by what they’re for.</DrawerDescription>
          </DrawerHeader>
          <div className="mx-5 mt-3 mb-8 space-y-7">
            {sections.map((s) => (
              <section key={s.id} aria-labelledby={named ? `more-${s.id}` : undefined}>
                {named ? (
                  <h3 id={`more-${s.id}`} className="mb-2 label-caps">
                    {s.label}
                  </h3>
                ) : null}
                <ul className="divide-y border-t border-rule/80">
                  {s.items.map((item) => {
                    const Icon = NAV_ICON[item.icon];
                    const current = isCurrent(path, item.href);
                    return (
                      <li key={item.href}>
                        <DrawerClose asChild>
                          <Link
                            href={item.href}
                            aria-current={current ? 'page' : undefined}
                            className={cn(
                              'flex h-13 items-center gap-3.5 transition-colors',
                              current ? 'font-semibold text-brand' : 'font-medium active:bg-accent',
                            )}
                          >
                            <Icon
                              aria-hidden
                              className={cn('size-5 shrink-0', current ? 'text-brand' : 'text-muted-foreground')}
                              strokeWidth={1.6}
                            />
                            <span className="flex-1">{item.label}</span>
                            {item.badge ? <Count n={item.badge} /> : null}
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
 * Phone navigation: a dock that floats just off the bottom edge, a sheet of frosted white with the page passing under
 * it. A soft pill sits behind the current screen and slides to whichever tab is picked. Tablets and wider use the side
 * panel instead.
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
    <>
      <nav
        aria-label="Main"
        className={cn(
          'fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-background/60 pb-[env(safe-area-inset-bottom)] backdrop-blur-2xl backdrop-saturate-150 md:hidden',
          hidden && 'hidden',
        )}
      >
        <ul className="relative flex h-(--tabbar-h) px-1.5" style={{ '--n': count, '--i': at } as CSSProperties}>
          {tabs.map((t) => {
            const on = isCurrent(path, t.href);
            return (
              <li key={t.href} className="flex-1">
                <Link
                  href={t.href}
                  aria-current={on ? 'page' : undefined}
                  className="relative z-10 block h-full rounded-2xl transition-transform outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:scale-95"
                >
                  <TabFace icon={t.icon} label={t.label} on={on} {...(t.badge ? { badge: t.badge } : {})} />
                  <Pending />
                </Link>
              </li>
            );
          })}
          {rest.length ? (
            <li className="flex-1">
              <MoreTab sections={more} on={inMore} />
            </li>
          ) : null}
        </ul>
      </nav>
    </>
  );
}
