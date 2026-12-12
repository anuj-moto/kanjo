'use client';
import { useActionState, useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { Check, ChevronDown, Info, Plus, Store } from 'lucide-react';
import { cn } from 'cn';
import { addOutletAction, switchOutlet } from '@/app/actions';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Notice } from '../notice';
import { blankOutlet, OutletFields } from '../outlet-fields';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '../responsive-dialog';
import type { Place } from './types';

const face = (outlet: Place, many: boolean, compact: boolean) => (
  <>
    {compact ? null : (
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-mint text-foreground/80 group-data-[collapsible=icon]:size-10">
        <Store aria-hidden className="size-4" />
      </span>
    )}
    <span className="min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
      <span className="block truncate text-sm leading-5 font-semibold">{outlet.name}</span>
      {!compact && outlet.city ? (
        <span className="block truncate text-xs leading-4 text-muted-foreground">{outlet.city}</span>
      ) : null}
    </span>
    {many ? (
      <ChevronDown
        aria-hidden
        className="size-4 shrink-0 opacity-60 transition-transform group-data-[collapsible=icon]:hidden group-data-[state=open]:rotate-180"
      />
    ) : null}
  </>
);

/**
 * The owner names a new outlet, another restaurant or branch, and is taken to it to set it up. The database makes them its
 * owner and refuses a name already in use.
 */
function AddOutlet({ open, onOpenChange, name }: { open: boolean; onOpenChange: (o: boolean) => void; name: string }) {
  const [state, action, busy] = useActionState(addOutletAction, null);
  const [value, setValue] = useState(name); // kept as typed when a name is refused
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <form action={action} className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Add an outlet</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Another restaurant or branch. You’ll be its owner. Only the name is needed now; the rest can wait. Add its
              team from People and its suppliers from Suppliers once you’re there.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-3">
            <div>
              <Label htmlFor="outlet-name" className="font-semibold">
                Name
              </Label>
              <Input
                id="outlet-name"
                name="name"
                required
                minLength={2}
                maxLength={60}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                autoComplete="off"
                autoCapitalize="words"
                placeholder="For example, Koramangala"
                className="mt-2"
              />
            </div>
            <OutletFields initial={blankOutlet} />
            {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? <Spinner aria-hidden /> : <Plus aria-hidden />}Add outlet
            </Button>
            <Button type="button" variant="secondary" size="lg" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </ResponsiveDialogFooter>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/**
 * The outlet everything on screen belongs to. Only the owner and the accountant can have more than one; for them it opens
 * a dropdown with a search box and every outlet, the current one ticked. Picking one shows its screens. The owner also
 * finds "Add an outlet" at the foot of it (the dropdown opens for them even with one outlet). Everyone else sees the
 * name, nothing to tap.
 */
export function OutletSwitcher({
  outlet,
  outlets,
  canAdd = false,
  variant = 'header',
  className,
}: {
  outlet: Place;
  outlets: Place[];
  canAdd?: boolean;
  variant?: 'header' | 'sidebar' | 'bar';
  className?: string;
}) {
  const many = outlets.length > 1 || canAdd;
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [pending, start] = useTransition();
  // A new outlet moves the owner to it: the form closes, and the search is cleared, once the outlet on screen changes.
  useEffect(() => {
    setAdding(false);
    setSearch('');
  }, [outlet.id]);
  const shell =
    variant === 'sidebar'
      ? 'flex h-12 w-full min-w-0 items-center gap-2.5 rounded-lg border border-sidebar-border px-2 text-foreground transition-colors group-data-[collapsible=icon]:size-10 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-full group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:shadow-none'
      : // Under the header on a phone: the outlet's name over where it is, the whole row the way to switch.
        variant === 'bar'
        ? 'group flex h-14 w-full min-w-0 items-center gap-3 border px-3.5 text-foreground transition-colors'
        : 'group flex h-11 min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 transition-colors';
  if (!many) return <div className={cn(shell, className)}>{face(outlet, false, variant === 'header')}</div>;

  // A name typed in the search that isn't an outlet yet is offered as the new one.
  const typed = search.trim().replace(/\s+/g, ' ');
  const newName = typed.length >= 2 && !outlets.some((o) => o.name.toLowerCase() === typed.toLowerCase()) ? typed : '';
  const go = (id: string) => {
    setOpen(false);
    if (id === outlet.id) return;
    const fd = new FormData();
    fd.set('outletId', id);
    start(() => switchOutlet(fd));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Outlet: ${outlet.name}. Switch outlet`}
        disabled={pending}
        className={cn(
          shell,
          'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
          variant === 'sidebar'
            ? 'hover:bg-sidebar-accent data-[state=open]:bg-sidebar-accent'
            : variant === 'bar'
              ? 'active:bg-accent data-[state=open]:bg-accent'
              : 'hover:bg-accent data-[state=open]:bg-accent',
          className,
        )}
      >
        {pending ? (
          <>
            <Spinner className="size-4 shrink-0" />
            <span className="truncate text-sm font-semibold">Opening…</span>
          </>
        ) : (
          face(outlet, true, variant === 'header')
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-[min(20rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl p-0 shadow-xl"
        // On a phone the list is short enough to tap straight away; the keyboard only comes up when they tap the search.
        onOpenAutoFocus={(e) => {
          if (window.matchMedia('(pointer: coarse)').matches) e.preventDefault();
        }}
      >
        <Command>
          <CommandInput
            placeholder="Find an outlet"
            aria-label="Find an outlet"
            value={search}
            onValueChange={setSearch}
          />
          <CommandList className="max-h-[min(22rem,60dvh)]">
            <CommandEmpty>No outlet by that name.</CommandEmpty>
            <CommandGroup heading="Your outlets" className="p-1.5">
              {outlets.map((o) => {
                const current = o.id === outlet.id;
                return (
                  <CommandItem
                    key={o.id}
                    value={`${o.name} ${o.id}`}
                    keywords={[o.name]}
                    onSelect={() => go(o.id)}
                    aria-current={current || undefined}
                    className="min-h-12 gap-3 rounded-xl px-2.5"
                  >
                    <span
                      className={cn(
                        'grid size-8 shrink-0 place-items-center rounded-md',
                        current ? 'bg-selected text-selected-foreground' : 'bg-mint text-foreground/80',
                      )}
                    >
                      <Store aria-hidden className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate', current ? 'font-semibold' : 'font-medium')}>{o.name}</span>
                      {o.city ? <span className="block truncate text-xs text-muted-foreground">{o.city}</span> : null}
                    </span>
                    {current ? <Check aria-label="Current outlet" className="size-4 text-brand" /> : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup className="p-1.5">
              <CommandItem forceMount value="outlet details" asChild className="min-h-12 gap-3 rounded-xl px-2.5">
                <Link href="/outlet" onClick={() => setOpen(false)}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-mint text-foreground/80">
                    <Info aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">Details of {outlet.name}</span>
                </Link>
              </CommandItem>
            </CommandGroup>
            {canAdd ? (
              <>
                <CommandSeparator />
                <CommandGroup className="p-1.5">
                  <CommandItem
                    forceMount
                    value="add an outlet"
                    onSelect={() => {
                      setOpen(false);
                      setAdding(true);
                    }}
                    className="min-h-12 gap-3 rounded-xl px-2.5"
                  >
                    <span className="grid size-8 shrink-0 place-items-center bg-primary-soft text-primary">
                      <Plus aria-hidden className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      {newName ? `Add “${newName}”` : 'Add an outlet'}
                    </span>
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
      {canAdd ? (
        <AddOutlet key={adding ? `open-${newName}` : 'closed'} open={adding} onOpenChange={setAdding} name={newName} />
      ) : null}
    </Popover>
  );
}
