import type { ReactNode } from 'react';
import Link from 'next/link';
import { Banknote, ChevronDown, ChevronRight, CircleCheck, ListTodo, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Money } from './money';
import { toneSoft, toneText, type Tone } from './status';

/** One thing that waits for this person: what it is, how many or how much, and where to deal with it. */
export interface WaitItem { key: string; icon: LucideIcon; title: string; note?: ReactNode; amount?: number; tone: Tone; href: string }

function Row({ item }: { item: WaitItem }) {
  const Icon = item.icon;
  return (
    <li>
      <Link href={item.href} className="group flex min-h-16 items-center gap-3.5 px-4 py-3 transition-colors hover:bg-accent/50 active:bg-accent/70">
        <span className={cn('grid size-10 shrink-0 place-items-center rounded-full', toneSoft(item.tone), toneText(item.tone))}><Icon aria-hidden className="size-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.title}</span>
          {item.note ? <span className="block truncate text-sm text-muted-foreground">{item.note}</span> : null}
        </span>
        {item.amount ? <Money kobo={item.amount} className="shrink-0 font-semibold" /> : null}
        <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

/** The label row every container in At a glance starts with: a small icon, what it is, and a figure on the right. */
function Label({ icon: Icon, children, aside }: { icon: LucideIcon; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-4 pt-3.5 pb-2 text-[0.8125rem] font-medium text-muted-foreground">
      <Icon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{children}</span>
      {aside ? <span className="shrink-0">{aside}</span> : null}
    </div>
  );
}

/**
 * The day's decisions waiting on this person, as one container in At a glance, most pressing first. The first three
 * show; "See N more" opens the rest in place, below them, and "Show less" folds them away again. `elsewhere` says what
 * sits with the other manager, for oversight.
 */
export function NeedsYou({ items, elsewhere, show = 3 }: { items: WaitItem[]; elsewhere?: string | null; show?: number }) {
  const first = items.slice(0, show), rest = items.slice(show);
  return (
    <Card className="col-span-full gap-0 overflow-hidden rounded-2xl border-border/70 py-0">
      <Label icon={ListTodo} aside={items.length ? `${items.length} ${items.length === 1 ? 'thing' : 'things'}` : undefined}>Needs you</Label>
      {items.length ? (
        <Collapsible>
          <ul className="divide-y border-t">{first.map((i) => <Row key={i.key} item={i} />)}</ul>
          {rest.length ? (
            <>
              <CollapsibleContent className="data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0">
                <ul className="divide-y border-t">{rest.map((i) => <Row key={i.key} item={i} />)}</ul>
              </CollapsibleContent>
              <CollapsibleTrigger className="group flex min-h-11 w-full items-center justify-center gap-1 border-t px-4 py-2.5 text-sm font-semibold text-brand outline-none transition-colors hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:ring-inset">
                <span className="group-data-[state=open]:hidden">See {rest.length} more</span>
                <span className="hidden group-data-[state=open]:inline">Show less</span>
                <ChevronDown aria-hidden className="size-4 transition-transform duration-200 group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
            </>
          ) : null}
        </Collapsible>
      ) : (
        <p className="flex items-center gap-2.5 border-t px-4 py-3.5 font-semibold">
          <CircleCheck aria-hidden className="size-5 text-success" />Nothing waits for you
        </p>
      )}
      {elsewhere ? <p className="border-t px-4 py-2.5 text-sm text-muted-foreground">{elsewhere}</p> : null}
    </Card>
  );
}

/** A supplier bill due soon or already late, as Today lists it. */
export interface DueRow { documentId: number; supplier: string; invoiceNo: string | null; outstanding: number; dueDate: string; when: 'overdue' | 'today' | 'tomorrow'; dueLabel: string }

/**
 * Supplier payments due tomorrow or today, and any already late, so nobody is caught out. Shown only while there are
 * any; each row goes to Payments, where the owner pays.
 */
export function PaymentsDue({ items }: { items: DueRow[] }) {
  if (!items.length) return null;
  const total = items.reduce((t, i) => t + i.outstanding, 0);
  const tone = (w: DueRow['when']): Tone => (w === 'tomorrow' ? 'wait' : 'stop');
  return (
    <Card className="col-span-full gap-0 overflow-hidden rounded-2xl border-border/70 py-0">
      <Label icon={Banknote} aside={<Money kobo={total} className="font-semibold text-foreground" />}>Payments due</Label>
      <ul className="divide-y border-t">
        {items.map((i) => (
          <li key={i.documentId}>
            <Link href="/payments" className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/50 active:bg-accent/70">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{i.supplier}{i.invoiceNo ? <span className="font-normal text-muted-foreground"> {i.invoiceNo}</span> : null}</span>
                <span className={cn('block text-sm font-medium', toneText(tone(i.when)))}>{i.dueLabel}</span>
              </span>
              <Money kobo={i.outstanding} className="shrink-0 font-semibold" />
              <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** A small tile for how things stand: a label, one figure or word, a short line under it. */
export function GlanceTile({ href, icon: Icon, label, value, note, tone, className }: { href: string; icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode; tone?: Tone; className?: string }) {
  return (
    <Link href={href} className={cn('group flex min-h-28 flex-col rounded-2xl border border-border/70 bg-card p-4 shadow-card transition-[background-color,transform] duration-150 hover:bg-accent/40 active:scale-[0.985]', className)}>
      <span className="flex items-center gap-2 text-[0.8125rem] font-medium text-muted-foreground">
        <Icon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
      </span>
      <span className="mt-auto block pt-3 text-[1.25rem] leading-7 font-semibold tracking-[-0.02em]">{value}</span>
      {note ? <span className={cn('mt-0.5 block text-[0.8125rem] leading-snug', tone ? toneText(tone) : 'text-muted-foreground')}>{note}</span> : null}
    </Link>
  );
}
