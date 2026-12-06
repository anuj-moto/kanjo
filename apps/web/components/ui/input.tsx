import * as React from "react"
import { cn } from "cn"

// 44px tall and 16px text, so a phone never zooms in on focus.
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 py-1 text-base transition-[color,box-shadow,border-color] outline-none selection:bg-brand-soft file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 read-only:bg-muted/40",
        "focus-visible:border-forest focus-visible:ring-[3px] focus-visible:ring-leaf/30 dark:focus-visible:border-leaf",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Input }
