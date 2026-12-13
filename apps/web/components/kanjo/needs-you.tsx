import { Fold } from '@/components/kanjo/fold';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, CircleCheck, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Money } from './money';
import { Panel } from './primitives';
import { toneText, type Tone } from './status';

/** One thing that waits for this person: what it is, how many or how much, and where to deal with it. */
export interface WaitItem {
  key: string;
  icon: LucideIcon;
  title: string;
  note?: ReactNode;
  amount?: number;
  tone: Tone;
  href: string;
}

function Row({ item }: { item: WaitItem }) {
  const Icon = item.icon;
  return (
    <li>
      <Link
        href={item.href}
        className="group flex min-h-16 items-center gap-3.5 px-5 py-3.5 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent active:bg-accent"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border">
          <Icon aria-hidden className={cn('size-4', toneText(item.tone))} strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.title}</span>
          {item.note ? (
            <span className="block truncate text-[0.8125rem] text-muted-foreground">{item.note}</span>
          ) : null}
        </span>
        {item.amount ? <Money kobo={item.amount} className="shrink-0 font-semibold" /> : null}
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      </Link>
    </li>
  );
}

/**
 * The day's decisions waiting on this person, as rows in one panel, most pressing first. The first four show;
 * "See N more" opens the rest in place. `elsewhere` says what sits with the other manager, for oversight.
 */
export function NeedsYou({
  items,
  elsewhere,
  show = 4,
}: {
  items: WaitItem[];
  elsewhere?: string | null;
  show?: number;
}) {
  const first = items.slice(0, show),
    rest = items.slice(show);
  return (
    <Panel title="Needs you" aside={items.length ? items.length : undefined}>
      {items.length ? (
        <Collapsible>
          <ul className="divide-y">
            {first.map((i) => (
              <Row key={i.key} item={i} />
            ))}
          </ul>
          {rest.length ? (
            <>
              <CollapsibleContent>
                <ul className="divide-y border-t">
                  {rest.map((i) => (
                    <Row key={i.key} item={i} />
                  ))}
                </ul>
              </CollapsibleContent>
              <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-1.5 border-t px-5 text-[0.8125rem] font-medium text-brand transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent pointer-coarse:min-h-11">
                <span className="group-data-[state=open]:hidden">See {rest.length} more</span>
                <span className="hidden group-data-[state=open]:inline">Show less</span>
                <ChevronDown
                  aria-hidden
                  className="size-4 transition-transform duration-200 group-data-[state=open]:rotate-180"
                />
              </CollapsibleTrigger>
            </>
          ) : null}
        </Collapsible>
      ) : (
        <p className="flex items-center gap-2.5 px-5 py-3 font-medium">
          <CircleCheck aria-hidden className="size-4 text-success" strokeWidth={1.75} />
          Nothing waits for you
        </p>
      )}
      {elsewhere ? <p className="border-t px-5 py-3 text-[0.8125rem] text-muted-foreground">{elsewhere}</p> : null}
    </Panel>
  );
}

/** A supplier bill due soon or already late, as Today lists it. */
export interface DueRow {
  documentId: number;
  supplier: string;
  invoiceNo: string | null;
  outstanding: number;
  dueDate: string;
  when: 'overdue' | 'today' | 'tomorrow';
  dueLabel: string;
}

/**
 * Supplier payments due tomorrow or today, and any already late, so nobody is caught out. Shown only while there are
 * any; each row goes to Payments, where the owner pays.
 */
export function PaymentsDue({ items }: { items: DueRow[] }) {
  if (!items.length) return null;
  const total = items.reduce((t, i) => t + i.outstanding, 0);
  const tone = (w: DueRow['when']): Tone => (w === 'tomorrow' ? 'wait' : 'stop');
  const groups = (
    [
      ['overdue', 'Overdue'],
      ['today', 'Today'],
      ['tomorrow', 'Tomorrow'],
    ] as const
  )
    .map(([when, label]) => ({ when, label, rows: items.filter((i) => i.when === when) }))
    .filter((g) => g.rows.length);
  return (
    <Panel title="Payments due" aside={<Money kobo={total} className="font-semibold text-foreground" />}>
      {/* The whole of it at a glance: one tile for what is late, one for today, one for tomorrow. */}
      <ul className="grid auto-cols-fr grid-flow-col divide-x border-b">
        {groups.map((g) => (
          <li key={g.when} className="min-w-0">
            <Link
              href="/payments"
              className="block px-4 py-4 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent sm:px-5"
            >
              <span className={cn('block truncate label-caps', toneText(tone(g.when)))}>{g.label}</span>
              <Money
                compact
                variant="stat"
                kobo={g.rows.reduce((t, i) => t + i.outstanding, 0)}
                className="mt-2 block text-[1.375rem] leading-none font-medium tracking-[-0.02em]"
              />
              <span className="mt-1.5 block text-xs text-muted-foreground">
                {g.rows.length} {g.rows.length === 1 ? 'bill' : 'bills'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <ul className="divide-y">
        <Fold show={3} noun={['bill', 'bills']} className="px-5">
          {items.map((i) => (
            <li key={i.documentId}>
              <Link
                href="/payments"
                className="group flex min-h-14 items-center gap-3.5 px-5 py-3 transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent active:bg-accent"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {i.supplier}
                    {i.invoiceNo ? <span className="font-normal text-muted-foreground"> {i.invoiceNo}</span> : null}
                  </span>
                  <span className={cn('block text-[0.8125rem] font-medium', toneText(tone(i.when)))}>{i.dueLabel}</span>
                </span>
                <Money kobo={i.outstanding} className="shrink-0 font-semibold" />
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              </Link>
            </li>
          ))}
        </Fold>
      </ul>
    </Panel>
  );
}
