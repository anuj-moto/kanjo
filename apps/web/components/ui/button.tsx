import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';

// Buttons have 8px corners. The main action is royal blue with white text, one per screen; the rest are a hairline outline.
// On a desk a button is 40px (36px small); on a touch screen every size grows to at least 44px. Every press gives a little.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/40 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[1.125rem]",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary-hover',
        destructive:
          'bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive/30',
        outline:
          'border border-foreground/30 bg-transparent text-foreground hover:border-foreground/60 hover:bg-foreground/[0.06]',
        secondary: 'bg-foreground/[0.09] text-foreground hover:bg-foreground/[0.15]',
        ghost: 'text-foreground hover:bg-accent',
        link: 'h-auto px-0 text-brand underline-offset-4 hover:underline active:scale-100',
        forest: 'bg-(color:--cover) text-cover-foreground hover:bg-cover-2',
      },
      size: {
        default: 'h-10 px-5 has-[>svg]:px-4 pointer-coarse:h-12',
        xs: "h-7 gap-1 px-2.5 text-xs has-[>svg]:px-2 pointer-coarse:h-11 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-9 gap-1.5 px-4 text-[0.8125rem] has-[>svg]:px-3 pointer-coarse:h-11',
        lg: 'h-12 px-6 text-[0.9375rem] has-[>svg]:px-5',
        icon: 'size-10 pointer-coarse:size-11',
        'icon-xs': "size-7 pointer-coarse:size-11 [&_svg:not([class*='size-'])]:size-3.5",
        'icon-sm': 'size-8 pointer-coarse:size-11',
        'icon-lg': 'size-12',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
