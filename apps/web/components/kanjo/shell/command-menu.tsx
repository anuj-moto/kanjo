'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { NAV_ICON } from './icons';
import type { NavSection } from './nav';

/** Wide screens: jump to any screen by typing its name (Ctrl or ⌘ + K), from the bar above every screen. Navigation only; nothing is changed from here. */
export function CommandMenu({ sections }: { sections: NavSection[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Go to a screen"
        className="flex h-10 items-center gap-2.5 rounded-md px-3 text-sm text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring lg:w-72 lg:bg-foreground/[0.045] lg:hover:bg-foreground/[0.07]"
      >
        <Search aria-hidden className="size-[1.125rem]" strokeWidth={1.75} />
        <span className="hidden lg:inline">Go to a screen</span>
        <Kbd className="ml-auto hidden text-muted-foreground lg:inline-flex">Ctrl K</Kbd>
      </button>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Go to a screen"
        description="Type a screen's name, then press Enter."
        className="sm:max-w-md"
      >
        <CommandInput placeholder="Go to…" />
        <CommandList>
          <CommandEmpty>No screen by that name.</CommandEmpty>
          {sections.map((s) => (
            <CommandGroup key={s.id} heading={sections.length > 1 ? s.label : 'Screens'}>
              {s.items.map((item) => {
                const Icon = NAV_ICON[item.icon];
                return (
                  <CommandItem
                    key={item.href}
                    value={item.label}
                    onSelect={() => {
                      setOpen(false);
                      router.push(item.href);
                    }}
                  >
                    <Icon aria-hidden className="text-muted-foreground" />
                    <span className="flex-1">{item.label}</span>
                    {item.badge ? (
                      <span className="text-xs font-semibold text-muted-foreground">{item.badge} waiting</span>
                    ) : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>
    </>
  );
}
