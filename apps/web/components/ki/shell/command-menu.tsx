'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { NAV_ICON } from './icons';
import type { NavSection } from './nav';

/** Wide screens: jump to any screen by typing its name (Ctrl or ⌘ + K). Navigation only; nothing is changed from here. */
export function CommandMenu({ sections }: { sections: NavSection[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setOpen((o) => !o); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} className="w-64 justify-between bg-card font-normal text-muted-foreground">
        <span className="flex items-center gap-2"><Search aria-hidden className="size-4" />Go to a screen…</span>
        <Kbd>Ctrl K</Kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen} title="Go to a screen" description="Type a screen's name, then press Enter." className="sm:max-w-md">
        <CommandInput placeholder="Go to…" />
        <CommandList>
          <CommandEmpty>No screen by that name.</CommandEmpty>
          {sections.map((s) => (
            <CommandGroup key={s.id} heading={sections.length > 1 ? s.label : 'Screens'}>
              {s.items.map((item) => {
                const Icon = NAV_ICON[item.icon];
                return (
                  <CommandItem key={item.href} value={item.label} onSelect={() => { setOpen(false); router.push(item.href); }}>
                    <Icon aria-hidden className="text-muted-foreground" />
                    <span className="flex-1">{item.label}</span>
                    {item.badge ? <span className="text-xs font-semibold text-muted-foreground">{item.badge} waiting</span> : null}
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
