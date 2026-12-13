'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from 'cn';
import { matches } from '@/lib/search';

// A search box that narrows a server-rendered list as you type, without a trip to the server. The scope holds what was
// typed; each row says what it can be found by; rows that don't match step aside.

const Query = createContext<{ q: string; set: (q: string) => void }>({ q: '', set: () => {} });

export function SearchScope({ children }: { children: ReactNode }) {
  const [q, set] = useState('');
  return <Query.Provider value={{ q, set }}>{children}</Query.Provider>;
}

export function SearchField({
  label,
  placeholder,
  className,
}: {
  label: string;
  placeholder: string;
  className?: string;
}) {
  const { q, set } = useContext(Query);
  return (
    <div className={cn('relative', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground"
      />
      <input
        type="search"
        value={q}
        onChange={(e) => set(e.target.value)}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="search"
        className="h-12 w-full rounded-md border border-input bg-background pr-12 pl-12 text-base transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-brand focus-visible:ring-[3px] focus-visible:ring-ring/25 [&::-webkit-search-cancel-button]:hidden"
      />
      {q ? (
        <button
          type="button"
          onClick={() => set('')}
          aria-label="Clear the search"
          className="absolute top-1/2 right-1 grid size-11 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

/** One row of the list, shown while it matches what was typed. */
export function SearchHit({ text, children }: { text: string; children: ReactNode }) {
  const { q } = useContext(Query);
  return !q || matches(q, text) ? <>{children}</> : null;
}

/** A whole group (a card, a section), shown while anything in it matches, so no empty card is left behind. */
export function SearchGroup({ texts, children }: { texts: string[]; children: ReactNode }) {
  const { q } = useContext(Query);
  return !q || texts.some((t) => matches(q, t)) ? <>{children}</> : null;
}

/** Said once, under the list, when nothing in it matches. */
export function SearchNone({ texts, children }: { texts: string[]; children: ReactNode }) {
  const { q } = useContext(Query);
  return q && !texts.some((t) => matches(q, t)) ? (
    <p className="rounded-2xl bg-card px-5 py-4 text-sm text-muted-foreground" role="status">
      {children}
    </p>
  ) : null;
}
