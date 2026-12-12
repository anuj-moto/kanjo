import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import { ACCOUNTS, formatRupees, parseRupees, type AccountCode } from '@kanjo/core';
import { ChevronLeft, ChevronRight, CircleCheck, CircleDashed, Download, FileSpreadsheet, Lock } from 'lucide-react';
import { personNames } from '@/server/books';
import { monthOf, monthView } from '@/server/accountant';
import { has, requireViewer } from '@/server/session';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { SignMonth } from '../forms';
import { ReconcileTabs } from '../tabs';
import { StockCountForm, TallyNamesForm } from './forms';
import { balancesThrough, monthReports, REPORTS, tallyNames, type ReportKey } from '@/server/month-reports';
import { today } from '@/server/dates';
import { accountHref, entriesHref } from '@/lib/links';
import { Disclosure } from '@/components/kanjo/disclosure';

const FILES: ReportKey[] = ['pnl', 'bs', 'gst', 'gstr1', 'tb', 'gl', 'daybook', 'sales', 'purchases'];
const percent = (bp: number) => `${(bp / 100).toFixed(1)}%`;

/** A sheet row's figure ("1,23,456.50", "−500", as the CSV writes it) as rupees on screen: "₹1,23,456.50", "−₹500". */
const sheetRupees = (figure: string) => {
  const negative = figure.startsWith('−');
  const k = parseRupees(negative ? figure.slice(1) : figure);
  return formatRupees(negative ? -k : k);
};

const label = (month: string) =>
  new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}T00:00:00Z`),
  );
const short = (month: string) =>
  new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${month}T00:00:00Z`));
const shift = (month: string, n: number) => {
  const d = new Date(`${month}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

/** The month: what must be true to sign it, the purchases sheet in the old layout, and the owner's own approvals. */
export default async function Month({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const month = monthOf((await searchParams).month);
  const [m, r] = await Promise.all([monthView(v.person.id, v.outlet.id, month), monthReports(v.outlet.id, month)]);
  const [balances, tally] = await Promise.all([balancesThrough(v.outlet.id, r.to), tallyNames(v.outlet.id)]);
  const names = await personNames([
    m.close?.accountant_signed_by ?? null,
    m.close?.owner_signed_by ?? null,
    ...r.counts.map((c) => c.counted_by),
  ]);
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));
  const isOwner = has(v, 'owner');
  const signed = !!(m.close?.accountant_signed_at && m.close?.owner_signed_at);
  const ready = m.gates.every((g) => g.ok);
  const myTurn =
    !v.readOnly && !signed && ready && (isOwner ? !!m.close?.accountant_signed_at : !m.close?.accountant_signed_at);
  const ym = month.slice(0, 7);
  const lastCount = r.counts[0];
  const canCount = !v.readOnly && !signed && today() >= r.to;
  const range = { from: r.from, to: r.to };
  const tallyAccounts = [...new Set([...balances.map((b) => b.account_code), ...tally.keys()])]
    .sort()
    .map((code) => ({ code, name: ACCOUNTS[code as AccountCode]?.name ?? code, tally: tally.get(code) ?? '' }));

  return (
    <div className="max-w-2xl">
      <PageHeader title="Reconcile" />
      <ReconcileTabs current="/reconcile/month" />
      {/* The month in the middle, never wrapped; its neighbours by their short names on a phone. */}
      <div className="mb-5 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <Button asChild size="sm" variant="outline" className="justify-self-start">
          <Link
            href={`/reconcile/month?month=${shift(month, -1)}`}
            aria-label={`Previous month, ${label(`${shift(month, -1)}-01`)}`}
          >
            <ChevronLeft aria-hidden />
            <span className="sm:hidden">{short(`${shift(month, -1)}-01`)}</span>
            <span className="hidden sm:inline">{label(`${shift(month, -1)}-01`)}</span>
          </Link>
        </Button>
        <span className="text-lg font-bold whitespace-nowrap">{label(month)}</span>
        <Button asChild size="sm" variant="outline" className="justify-self-end">
          <Link
            href={`/reconcile/month?month=${shift(month, 1)}`}
            aria-label={`Next month, ${label(`${shift(month, 1)}-01`)}`}
          >
            <span className="sm:hidden">{short(`${shift(month, 1)}-01`)}</span>
            <span className="hidden sm:inline">{label(`${shift(month, 1)}-01`)}</span>
            <ChevronRight aria-hidden />
          </Link>
        </Button>
      </div>

      <ListCard className="px-4">
        <Row
          label="Accountant"
          note={
            m.close?.accountant_signed_at
              ? `Signed by ${who(m.close.accountant_signed_by)}, ${dayOf(new Date(m.close.accountant_signed_at))} ${clock(m.close.accountant_signed_at)}`
              : 'Not signed'
          }
        >
          {m.close?.accountant_signed_at ? (
            <StatusBadge tone="ok">Signed</StatusBadge>
          ) : (
            <StatusBadge tone="quiet">Waiting</StatusBadge>
          )}
        </Row>
        <Row
          label="Owner"
          note={
            m.close?.owner_signed_at
              ? `Signed by ${who(m.close.owner_signed_by)}, ${dayOf(new Date(m.close.owner_signed_at))} ${clock(m.close.owner_signed_at)}`
              : 'Signs after the accountant'
          }
        >
          {m.close?.owner_signed_at ? (
            <StatusBadge tone="ok">Signed</StatusBadge>
          ) : (
            <StatusBadge tone="quiet">Waiting</StatusBadge>
          )}
        </Row>
      </ListCard>
      {signed ? (
        <p className="mt-3 flex items-center gap-2 rounded-xl bg-success-soft px-4 py-3 font-medium text-success">
          <Lock aria-hidden className="size-4" />
          {label(month)} is signed off. The books refuse any entry dated in it; a correction is an adjustment in an open
          month.
        </p>
      ) : null}

      {!signed ? (
        <Section title="Before signing">
          <ul className="space-y-1.5 rounded-2xl bg-card p-5 text-sm">
            {m.gates.map((g) => (
              <li key={g.key} className="flex items-start gap-2">
                {g.ok ? (
                  <CircleCheck aria-label="Passes" className="mt-0.5 size-4 shrink-0 text-success" />
                ) : (
                  <CircleDashed aria-label="Not yet" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <span className={g.ok ? 'text-muted-foreground' : 'font-medium'}>
                  {g.ok
                    ? ({
                        ended: 'The month has ended',
                        days: 'Every day is closed to entries',
                        bills: 'No bill from the month waits',
                        differences: 'Every difference is explained',
                        stock: 'The stock is counted',
                      }[g.key] ?? g.key)
                    : g.detail}
                </span>
              </li>
            ))}
          </ul>
          {myTurn ? (
            <div className="mt-3">
              <SignMonth month={month} label={label(month)} owner={isOwner} />
            </div>
          ) : !v.readOnly && ready && isOwner && !m.close?.accountant_signed_at ? (
            <p className="mt-3 text-sm text-muted-foreground">The accountant signs first; you sign after.</p>
          ) : !v.readOnly && ready && !isOwner && m.close?.accountant_signed_at ? (
            <p className="mt-3 text-sm text-muted-foreground">You signed. Waiting for the owner.</p>
          ) : null}
        </Section>
      ) : null}

      <Section
        title="Profit and loss"
        aside={r.pnl.foodCostBp !== null ? `Food cost ${percent(r.pnl.foodCostBp)}` : undefined}
      >
        <ListCard className="px-4">
          {r.pnl.rows.map((row) => {
            const label = row.accounts.length ? (
              <Link
                className="hover:underline"
                href={
                  row.accounts.length === 1
                    ? accountHref(row.accounts[0]!, range)
                    : entriesHref({ ...range, account: row.accounts.join(',') })
                }
              >
                {row.label}
              </Link>
            ) : (
              row.label
            );
            return (
              <Row
                key={row.key}
                total={row.kind === 'total'}
                label={
                  row.indent ? (
                    <span className="pl-3 text-muted-foreground">{label}</span>
                  ) : row.kind === 'subtotal' ? (
                    <span className="font-semibold">{label}</span>
                  ) : (
                    label
                  )
                }
              >
                <Money kobo={row.key === 'stock' || row.key === 'profit' ? Math.abs(row.amount) : row.amount} />
              </Row>
            );
          })}
        </ListCard>
        <p className="mt-2 text-sm text-muted-foreground">{r.pnl.stockNote}</p>
      </Section>

      <Section
        title="Stock count"
        aside={
          lastCount ? (
            lastCount.counted ? (
              <StatusBadge tone="ok">Counted</StatusBadge>
            ) : (
              <StatusBadge tone="wait">Not counted</StatusBadge>
            )
          ) : (
            <StatusBadge tone="quiet">Waiting</StatusBadge>
          )
        }
      >
        {r.counts.length ? (
          <ListCard className="mb-3 px-4">
            {r.counts.map((c, i) => (
              <Row
                key={c.id}
                label={c.counted ? (i === 0 ? 'Stock on hand at cost' : 'An earlier count') : 'Not counted'}
                note={`${who(c.counted_by)}, ${dayOf(new Date(c.counted_at))} ${clock(c.counted_at)}${c.note ? `. ${c.note}` : ''}${c.counted ? `. The books held ${formatRupees(c.book_kobo)}` : ''}`}
              >
                {c.counted && c.value_kobo !== null ? <Money kobo={c.value_kobo} /> : ''}
              </Row>
            ))}
          </ListCard>
        ) : (
          <p className="mb-3 text-sm text-muted-foreground">
            Count the stock on the month’s last night, at cost. The books hold {formatRupees(r.stockBook)} of stock now.
          </p>
        )}
        {canCount ? (
          <StockCountForm month={month} label={label(month)} recount={r.counts.length > 0} />
        ) : !signed && today() < r.to ? (
          <p className="text-sm text-muted-foreground">
            The count is recorded from {longDate(r.to)}, the month’s last day.
          </p>
        ) : null}
      </Section>

      <Section
        title="Files for the accountant"
        aside={
          <Link href={`/reconcile/gst?month=${ym}`} className="font-semibold text-brand">
            GST
          </Link>
        }
      >
        <ListCard className="px-4">
          {FILES.map((k) => (
            <Row key={k} label={REPORTS[k]}>
              <span className="flex gap-4 text-sm">
                <a
                  href={`/reconcile/month/export?month=${ym}&report=${k}&format=csv`}
                  className="inline-flex items-center gap-1 font-semibold text-brand"
                >
                  <Download aria-hidden className="size-4" />
                  CSV
                </a>
                <a
                  href={`/reconcile/month/export?month=${ym}&report=${k}&format=xlsx`}
                  className="inline-flex items-center gap-1 font-semibold text-brand"
                >
                  <FileSpreadsheet aria-hidden className="size-4" />
                  Excel
                </a>
              </span>
            </Row>
          ))}
          <Row label="Tally vouchers" note="Gateway of Tally, Import, Transactions">
            <a
              href={`/reconcile/month/export?month=${ym}&report=tally`}
              className="inline-flex items-center gap-1 text-sm font-semibold text-brand"
            >
              <Download aria-hidden className="size-4" />
              XML
            </a>
          </Row>
        </ListCard>
        <p className="mt-2 text-sm text-muted-foreground">
          {signed
            ? 'The month is signed: these are final.'
            : 'Built from the books now, and named “draft” until the month is signed.'}
        </p>
        {!v.readOnly ? (
          <Disclosure className="mt-3" label="Ledger names in Tally">
            <div className="mt-3">
              <TallyNamesForm company={r.outlet.tally_company ?? ''} accounts={tallyAccounts} />
            </div>
          </Disclosure>
        ) : null}
      </Section>

      <Section
        title="Purchases sheet"
        aside={
          <a
            href={`/reconcile/month/export?month=${ym}`}
            className="inline-flex items-center gap-1 font-semibold text-brand"
          >
            <Download aria-hidden className="size-4" />
            CSV
          </a>
        }
      >
        <ListCard className="px-4">
          <Fold as="div" show={8} noun={['line', 'lines']}>
            {m.sheet.rows
              .filter((r) => r.day)
              .slice(0, 40)
              .map((r, i) => (
                <Row key={i} label={r.description} note={`${r.day}${r.remarks ? `. ${r.remarks}` : ''}`}>
                  {sheetRupees(r.amount)}
                </Row>
              ))}
          </Fold>
          {m.sheet.rows.filter((r) => r.day).length > 40 ? (
            <p className="py-3 text-sm text-muted-foreground">
              And {m.sheet.rows.filter((r) => r.day).length - 40} more in the CSV.
            </p>
          ) : null}
          <Row label="Total credit">
            <Money kobo={m.sheet.totalCredit} />
          </Row>
          <Row label="Total cash">
            <Money kobo={m.sheet.totalCash} />
          </Row>
          <Row total label="Total purchase">
            <Money kobo={m.sheet.total} />
          </Row>
        </ListCard>
        <p className="mt-2 text-sm text-muted-foreground">
          {m.close?.snapshot_id
            ? 'Frozen when the accountant signed; the CSV is that copy, fingerprinted.'
            : 'Built from the books now. It is frozen when the accountant signs.'}
        </p>
      </Section>

      <Section title="The owner’s own approvals" aside={m.own.length ? `${m.own.length}` : undefined}>
        {m.own.length ? (
          <ListCard className="px-4">
            {m.own.map((o) => (
              <Row key={o.key} label={o.what} note={longDate(o.day)}>
                {o.amount !== null ? <Money kobo={o.amount} /> : ''}
              </Row>
            ))}
          </ListCard>
        ) : (
          <p className="text-sm text-muted-foreground">None this month.</p>
        )}
      </Section>
      <Section title="Adjustments posted" aside={m.adjustments.length ? `${m.adjustments.length}` : undefined}>
        {m.adjustments.length ? (
          <ListCard className="px-4">
            {m.adjustments.map((a) => (
              <Row key={a.id} label={a.reason} note={a.business_date ? longDate(a.business_date) : undefined}>
                {a.self_approved ? <StatusBadge tone="wait">The owner’s own</StatusBadge> : ''}
              </Row>
            ))}
          </ListCard>
        ) : (
          <p className="text-sm text-muted-foreground">None this month.</p>
        )}
      </Section>
    </div>
  );
}
