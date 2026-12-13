'use client';
import { useContext, useState, type ReactNode } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Drawer as Vaul } from 'vaul';
import { cn } from 'cn';
import { useDesktopDialog } from '@/components/hooks/use-media-query';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { InPanel } from './responsive-dialog';

export interface ComboOption {
  value: string;
  label: string;
  hint?: string;
  keywords?: string[];
  disabled?: boolean;
  /** A heading the option is listed under; options sharing one sit together, in the order given. */ group?: string;
}

/**
 * Pick one from a long list by typing a few letters: suppliers, people, countries. A popover on a wide screen; a sheet
 * on a phone (stacked over the panel it was opened from). With `name` it also posts the value like a native field.
 */
export function Combobox({
  id,
  name,
  value,
  onValueChange,
  options,
  placeholder = 'Choose…',
  searchPlaceholder = 'Search…',
  emptyText = 'Nothing matches.',
  title,
  description,
  disabled,
  invalid,
  className,
  triggerLabel,
  contentClassName,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: {
  id?: string;
  name?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: ComboOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  title?: string;
  description?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  contentClassName?: string;
  triggerLabel?: (o: ComboOption | undefined) => ReactNode;
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  const [open, setOpen] = useState(false);
  const desktop = useDesktopDialog();
  const nested = useContext(InPanel);
  const chosen = options.find((o) => o.value === value);
  const groups = [
    ...options.reduce(
      (m, o) => m.set(o.group, [...(m.get(o.group) ?? []), o]),
      new Map<string | undefined, ComboOption[]>(),
    ),
  ];

  const trigger = (
    <button
      id={id}
      type="button"
      // aria-controls is added by the popover trigger this button sits in.
      // eslint-disable-next-line jsx-a11y/role-has-required-aria-props
      role="combobox"
      aria-expanded={open}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      onClick={desktop ? undefined : () => setOpen(true)}
      className={cn(
        'flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm transition-[border-color,box-shadow] outline-none pointer-coarse:h-12 pointer-coarse:text-base',
        'focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
    >
      <span className={cn('min-w-0 truncate', !chosen && 'text-muted-foreground')}>
        {triggerLabel ? triggerLabel(chosen) : (chosen?.label ?? placeholder)}
      </span>
      <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );

  const list = (
    <Command className="bg-transparent">
      <CommandInput placeholder={searchPlaceholder} />
      <CommandList className={cn(desktop ? 'max-h-72' : 'max-h-[min(60dvh,28rem)]')}>
        <CommandEmpty>{emptyText}</CommandEmpty>
        {groups.map(([heading, items]) => (
          <CommandGroup key={heading ?? ''} heading={heading}>
            {items.map((o) => (
              <CommandItem
                key={o.value}
                value={`${o.label} ${o.hint ?? ''} ${(o.keywords ?? []).join(' ')} ${o.value}`}
                disabled={o.disabled}
                onSelect={() => {
                  onValueChange(o.value);
                  setOpen(false);
                }}
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint ? <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{o.hint}</span> : null}
                <Check aria-hidden className={cn('size-4 shrink-0', o.value === value ? 'opacity-100' : 'opacity-0')} />
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );

  const hidden = name ? <input type="hidden" name={name} value={value} /> : null;

  if (desktop) {
    return (
      <>
        <Popover open={open} onOpenChange={setOpen} modal>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="start"
            className={cn('w-(--radix-popover-trigger-width) min-w-64 p-0', contentClassName)}
          >
            {list}
          </PopoverContent>
        </Popover>
        {hidden}
      </>
    );
  }

  const Root = nested ? Vaul.NestedRoot : Drawer;
  return (
    <>
      {trigger}
      {hidden}
      <Root open={open} onOpenChange={setOpen} repositionInputs={false}>
        <DrawerContent className="data-[vaul-drawer-direction=bottom]:max-h-[88dvh]">
          <div className="mx-auto w-full max-w-lg">
            <DrawerHeader className="pb-1">
              <DrawerTitle>{title ?? placeholder}</DrawerTitle>
              {description ? (
                <DrawerDescription>{description}</DrawerDescription>
              ) : (
                <DrawerDescription className="sr-only">Type to find one, then tap it.</DrawerDescription>
              )}
            </DrawerHeader>
            <div className="px-3 pb-5" data-vaul-no-drag>
              {list}
            </div>
          </div>
        </DrawerContent>
      </Root>
    </>
  );
}
