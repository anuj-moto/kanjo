'use client';

import { Children, useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from 'cn';

/**
 * A long list, folded: the first `show` children, then a text link that opens the rest in place ("See 14 more") and
 * closes them again. It adds no wrapper of its own, so it sits inside any list or card; `as` is the element the link
 * sits in (an li inside a ul). A list only one item over stays whole: folding a single row saves nothing.
 */
export function Fold({
  children,
  show = 6,
  as: Tag = 'li',
  noun,
  defaultOpen = false,
  className,
}: {
  children: ReactNode;
  show?: number;
  as?: 'li' | 'div';
  noun?: [one: string, many: string];
  defaultOpen?: boolean;
  className?: string;
}) {
  const items = Children.toArray(children);
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  if (items.length <= show + 1) return <>{items}</>;
  const rest = items.length - show;
  return (
    <>
      {open ? items : items.slice(0, show)}
      <Tag className={cn('list-none', className)}>
        <button
          type="button"
          aria-expanded={open}
          data-fold={id}
          onClick={() => setOpen(!open)}
          className="flex min-h-10 w-full items-center gap-1.5 text-left text-[0.8125rem] font-medium text-brand transition-colors outline-none hover:text-foreground focus-visible:underline pointer-coarse:min-h-11"
        >
          {open ? 'Show less' : `See ${rest} more${noun ? ` ${rest === 1 ? noun[0] : noun[1]}` : ''}`}
          <ChevronDown aria-hidden className={cn('size-4 transition-transform duration-200', open && 'rotate-180')} />
        </button>
      </Tag>
    </>
  );
}
