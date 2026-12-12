'use client';
import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { cn } from 'cn';
import { useDesktopDialog } from '@/components/hooks/use-media-query';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer';

/**
 * One panel, two shapes: a sheet that rises from the bottom on a phone (thumb reach, drag to dismiss) and a centred
 * dialog from a tablet up. The parts mirror the Drawer's, so a panel moves over by renaming. Long content scrolls
 * inside; the footer stays in reach at the bottom either way.
 */
const Desktop = createContext(false);
/** True inside a panel, so a picker opened from it stacks as a nested sheet on a phone. */
export const InPanel = createContext(false);

export function ResponsiveDialog({
  children,
  ...props
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  repositionInputs?: boolean;
  children: ReactNode;
}) {
  const desktop = useDesktopDialog();
  const { repositionInputs, ...rest } = props;
  return (
    <Desktop.Provider value={desktop}>
      {desktop ? (
        <Dialog {...rest}>{children}</Dialog>
      ) : (
        <Drawer repositionInputs={repositionInputs} {...rest}>
          {children}
        </Drawer>
      )}
    </Desktop.Provider>
  );
}

export function ResponsiveDialogTrigger(props: ComponentProps<typeof DialogTrigger>) {
  return useContext(Desktop) ? <DialogTrigger {...props} /> : <DrawerTrigger {...props} />;
}

export function ResponsiveDialogClose(props: ComponentProps<typeof DialogClose>) {
  return useContext(Desktop) ? <DialogClose {...props} /> : <DrawerClose {...props} />;
}

export function ResponsiveDialogContent({ className, children, ...props }: ComponentProps<typeof DrawerContent>) {
  if (useContext(Desktop)) {
    return (
      <DialogContent
        className={cn('flex max-h-[min(88dvh,52rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg', className)}
        {...(props as ComponentProps<typeof DialogContent>)}
      >
        <div data-slot="dialog-scroll" className="min-h-0 overflow-y-auto overscroll-contain">
          <InPanel.Provider value>{children}</InPanel.Provider>
        </div>
      </DialogContent>
    );
  }
  return (
    <DrawerContent className={className} {...props}>
      <InPanel.Provider value>{children}</InPanel.Provider>
    </DrawerContent>
  );
}

export function ResponsiveDialogHeader({ className, ...props }: ComponentProps<'div'>) {
  const desktop = useContext(Desktop);
  return (
    <div
      data-slot="responsive-dialog-header"
      className={cn('flex flex-col gap-1.5 px-5 pt-4 pb-3 text-left', desktop && 'px-6 pt-6 pr-14', className)}
      {...props}
    />
  );
}

export function ResponsiveDialogTitle({ className, ...props }: ComponentProps<typeof DialogTitle>) {
  const cls = cn('font-title text-xl leading-tight font-medium', className);
  return useContext(Desktop) ? <DialogTitle className={cls} {...props} /> : <DrawerTitle className={cls} {...props} />;
}

export function ResponsiveDialogDescription({ className, ...props }: ComponentProps<typeof DialogDescription>) {
  const cls = cn('text-sm text-muted-foreground', className);
  return useContext(Desktop) ? (
    <DialogDescription className={cls} {...props} />
  ) : (
    <DrawerDescription className={cls} {...props} />
  );
}

/** The padded middle of a panel. */
export function ResponsiveDialogBody({ className, ...props }: ComponentProps<'div'>) {
  const desktop = useContext(Desktop);
  return <div className={cn('px-5', desktop && 'px-6', className)} {...props} />;
}

/**
 * Stays at the bottom of the panel while a long form scrolls, so the action is always in reach. Its fill is solid (not a
 * sheet's glass), so the rows scrolling under it never show through.
 */
export function ResponsiveDialogFooter({ className, ...props }: ComponentProps<'div'>) {
  const desktop = useContext(Desktop);
  return (
    <div
      data-slot="responsive-dialog-footer"
      className={cn(
        'sticky bottom-0 mt-auto flex flex-col gap-2 bg-(--popover-solid) px-5 pt-3 pb-5',
        desktop && 'px-6 pb-6',
        className,
      )}
      {...props}
    />
  );
}

export const useIsDesktopDialog = () => useContext(Desktop);
