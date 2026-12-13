import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import {
  Banknote,
  BookCheck,
  CalendarCheck,
  CircleCheck,
  ClipboardCheck,
  KeyRound,
  MessageSquareText,
  PackageX,
  ReceiptText,
  Store,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { clock, dayOf, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import type { ActivityRow } from '@/server/people';

const ICON: Record<string, LucideIcon> = {
  entry: Banknote,
  bill: ReceiptText,
  decision: CircleCheck,
  order: ClipboardCheck,
  delivery: PackageX,
  request: MessageSquareText,
  cost: Wallet,
  day: CalendarCheck,
  supplier: Store,
  account: KeyRound,
  books: BookCheck,
};

/** What people did, day by day, newest first: from the records themselves, so nothing here can be typed in by hand. */
export function ActivityList({
  rows,
  names,
  showWho,
}: {
  rows: ActivityRow[];
  names: Map<string, string>;
  showWho: boolean;
}) {
  const days = [...new Set(rows.map((r) => dayOf(new Date(r.at))))];
  return (
    <div className="space-y-5">
      <Fold as="div" show={4} noun={['day', 'days']}>
        {days.map((day) => (
          <section key={day}>
            <h3 className="mb-2.5 px-0.5 text-sm font-semibold text-muted-foreground">{day}</h3>
            <ul className="divide-y overflow-hidden rounded-2xl bg-card">
              <Fold show={8} className="px-4">
                {rows
                  .filter((r) => dayOf(new Date(r.at)) === day)
                  .map((r, i) => {
                    const Icon = ICON[r.kind] ?? ClipboardCheck;
                    const body = (
                      <>
                        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-foreground">
                          <Icon aria-hidden className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[0.9375rem]">
                            {showWho ? (
                              <span className="font-semibold">
                                {plainName(names.get(r.person_id ?? '') ?? 'Someone')}{' '}
                              </span>
                            ) : null}
                            <span className={showWho ? undefined : 'font-medium'}>
                              {showWho ? r.title.charAt(0).toLowerCase() + r.title.slice(1) : r.title}
                            </span>
                          </span>
                          {r.detail ? (
                            <span className="block truncate text-sm text-muted-foreground">{r.detail}</span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-right">
                          {r.amount_kobo ? (
                            <Money kobo={r.amount_kobo} className="block text-sm font-semibold" />
                          ) : null}
                          <span className="block text-xs text-muted-foreground">{clock(r.at)}</span>
                        </span>
                      </>
                    );
                    return (
                      <li key={`${r.at}-${i}`}>
                        {r.link ? (
                          <Link
                            href={r.link}
                            className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-accent/50"
                          >
                            {body}
                          </Link>
                        ) : (
                          <div className="flex items-center gap-3 px-4 py-3.5">{body}</div>
                        )}
                      </li>
                    );
                  })}
              </Fold>
            </ul>
          </section>
        ))}
      </Fold>
    </div>
  );
}
