import { FileSpreadsheet } from 'lucide-react';
import { personNames } from '@/server/books';
import { NEEDED_CLEAN_DAYS, parallelView } from '@/server/parallel';
import { has, requireViewer, today } from '@/server/session';
import { dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { EmptyState, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Progress } from '@/components/ui/progress';
import { ReconcileTabs } from '../tabs';
import { ExplainDay, SheetPaste, SignRun } from './forms';

/**
 * The parallel run: the old purchases sheet beside the books, day by day. Thirty clean days in a row and the
 * accountant's signature, and the sheet can stop.
 */
export default async function Parallel() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const p = await parallelView(v.person.id, v.outlet.id);
  const names = await personNames([p.signoff?.signed_by ?? null]);
  const month = today().slice(0, 7);
  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile/parallel" />

      <div className="rounded-2xl bg-card p-5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-semibold">
            {p.streak} clean {p.streak === 1 ? 'day' : 'days'} in a row
          </span>
          <span className="text-sm text-muted-foreground">{NEEDED_CLEAN_DAYS} needed</span>
        </div>
        <Progress
          value={Math.min(100, (p.streak / NEEDED_CLEAN_DAYS) * 100)}
          aria-label={`${p.streak} of ${NEEDED_CLEAN_DAYS} clean days`}
          className="mt-2 h-2 bg-primary/15"
        />
        <p className="mt-2 text-sm text-muted-foreground">
          A clean day: the sheet’s credit and cash purchases equal the books to the rupee. An explained difference is
          recorded, but the count starts again.
        </p>
        {p.signoff ? (
          <p className="mt-3 rounded-xl bg-success-soft px-4 py-3 text-sm font-medium text-success">
            Signed off by {plainName(names.get(p.signoff.signed_by) ?? 'the accountant')} on{' '}
            {dayOf(new Date(p.signoff.signed_at))}: {p.signoff.clean_days} clean days to{' '}
            {longDate(p.signoff.through_day)}.
          </p>
        ) : has(v, 'accountant') && !v.readOnly ? (
          <SignRun streak={p.streak} needed={NEEDED_CLEAN_DAYS} />
        ) : null}
      </div>

      {!v.readOnly ? (
        <Section title="Paste the old sheet">
          <SheetPaste month={month} />
        </Section>
      ) : null}

      <Section
        title="Day by day"
        aside={p.rows.length ? `${p.rows.filter((r) => r.clean).length} of ${p.rows.length} clean` : undefined}
      >
        {p.rows.length ? (
          <ul className="space-y-2">
            {p.rows.map((r) => (
              <li key={r.day} className="rounded-2xl bg-card p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{longDate(r.day)}</span>
                  {r.clean ? (
                    <StatusBadge tone="ok">Clean</StatusBadge>
                  ) : r.explanation ? (
                    <StatusBadge tone="wait">Explained</StatusBadge>
                  ) : (
                    <StatusBadge tone="stop">Differs</StatusBadge>
                  )}
                </div>
                <div className="mt-1.5 grid grid-cols-3 gap-2 text-sm">
                  <span className="text-muted-foreground" />
                  <span className="text-muted-foreground">Sheet</span>
                  <span className="text-muted-foreground">Books</span>
                  <span>Credit</span>
                  <Money kobo={r.sheet_credit_kobo} />
                  <Money
                    kobo={r.app_credit_kobo}
                    className={r.sheet_credit_kobo !== r.app_credit_kobo ? 'font-semibold text-destructive' : undefined}
                  />
                  <span>Cash</span>
                  <Money kobo={r.sheet_cash_kobo} />
                  <Money
                    kobo={r.app_cash_kobo}
                    className={r.sheet_cash_kobo !== r.app_cash_kobo ? 'font-semibold text-destructive' : undefined}
                  />
                </div>
                {r.explanation ? (
                  <p className="mt-1.5 text-sm text-muted-foreground">“{r.explanation}”</p>
                ) : !r.clean && !v.readOnly ? (
                  <ExplainDay day={r.day} />
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={FileSpreadsheet} title="No sheet pasted yet">
            Paste the old purchases sheet for a month to compare it with the books, day by day.
          </EmptyState>
        )}
      </Section>
      {p.sheets.length ? (
        <p className="mt-4 text-xs text-muted-foreground">
          Sheets pasted: {p.sheets.map((s) => `${s.month.slice(0, 7)} (${s.lines} rows)`).join(', ')}.
        </p>
      ) : null}
    </div>
  );
}
