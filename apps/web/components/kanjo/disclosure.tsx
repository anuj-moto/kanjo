'use client';
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from 'cn';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

/** Something kept out of the way until asked for: a line of text that opens what's under it. */
export function Disclosure({
  label,
  children,
  className,
  triggerClassName,
  defaultOpen,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  triggerClassName?: string;
  defaultOpen?: boolean;
}) {
  return (
    <Collapsible className={className} defaultOpen={defaultOpen}>
      <CollapsibleTrigger
        className={cn(
          'group inline-flex min-h-9 items-center gap-1 rounded-md text-sm font-semibold text-brand outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:min-h-11',
          triggerClassName,
        )}
      >
        {label}
        <ChevronDown
          aria-hidden
          className="size-4 transition-transform duration-200 group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
