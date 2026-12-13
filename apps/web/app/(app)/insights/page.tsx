import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, CalendarCheck, ChartColumnIncreasing, Minus } from 'lucide-react';
import { cn } from 'cn';
import { formatRupees, rangeFor, type RangeKind } from '@kanjo/core';
import { insights } from '@/server/insights';
import { has, requireViewer, today } from '@/server/session';
import { longDate } from '@/components/kanjo/format';
import { LinkCard } from '@/components/kanjo/link-card';
import { Money } from '@/components/kanjo/money';
import { NavTabs } from '@/components/kanjo/nav-tabs';
import { EmptyNote, EmptyState, ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatCard } from '@/components/kanjo/stat-card';
import { accountHref, entriesHref } from '@/lib/links';
import { ChartCard } from '@/components/kanjo/chart-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AvgSpendChart, BalanceChart, CashFlowChart, CoversChart, ProfitChart, SalesChart, SpendChart } from './charts';
import { ExportMenu } from './export-menu';
import { RangePicker } from './range-picker';

export const metadata = { title: 'Insights' };

const KINDS: { kind: RangeKind; label: string }[] = [
  { kind: '4w', label: '4 weeks' },
  { kind: '3m', label: '3 months' },
  { kind: '12m', label: '12 months' },
  { kind: 'ytd', label: 'This year' },
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Tile figures step down a size on a phone, so a nine-figure amount fits half the screen.
const TILE = 'text-[1.1875rem] leading-7 sm:text-[1.5rem] sm:leading-8';
const fullDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  );
const span = (from: string, to: string) => `${fullDate(from)} to ${fullDate(to)}`;
const pct = (bp: number) => `${(Math.abs(bp) / 100).toFixed(Math.abs(bp) < 1000 ? 1 : 0)}%`;

/** The change against the period before, with its direction in an icon and a word, never in colour alone. */
function Change({ bp, goodWhenUp = true, points }: { bp: number | null; goodWhenUp?: boolean; points?: boolean }) {
  if (bp === null) return <span className="text-muted-foreground">Nothing earlier to compare</span>;
  const flat = bp === 0,
    up = bp > 0;
  const good = flat ? null : up === goodWhenUp;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 font-medium',
        good === null ? 'text-muted-foreground' : good ? 'text-success' : 'text-destructive',
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {flat
        ? 'Same as before'
        : `${up ? 'Up' : 'Down'} ${points ? `${(Math.abs(bp) / 100).toFixed(1)} points` : pct(bp)}`}
    </span>
  );
}

function Tbl({ head, rows, total }: { head: string[]; rows: ReactNode[][]; total?: ReactNode[] }) {
  return (
    <Table className="text-sm">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {head.map((h, i) => (
            <TableHead key={h} className={cn('h-9', i > 0 && 'text-right')}>
              {h}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={i}>
            {r.map((c, j) => (
              <TableCell key={j} className={cn('py-2', j > 0 && 'text-right figures')}>
                {c}
              </TableCell>
            ))}
          </TableRow>
        ))}
        {total ? (
          <TableRow className="font-semibold hover:bg-transparent">
            {total.map((c, j) => (
              <TableCell key={j} className={cn('py-2', j > 0 && 'text-right figures')}>
                {j > 0 ? <span className="inline-block py-0.5 total-rule">{c}</span> : c}
              </TableCell>
            ))}
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

export default async function Insights({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; from?: string; to?: string }>;
}) {
  const v = await requireViewer((v) => has(v, 'owner'));
  const sp = await searchParams;
  const day = today();
  const kind = (['4w', '3m', '12m', 'ytd', 'custom'] as RangeKind[]).find((k) => k === sp.range) ?? '3m';
  const range = rangeFor(kind, day, {
    from: sp.from && DATE.test(sp.from) ? sp.from : undefined,
    to: sp.to && DATE.test(sp.to) ? (sp.to > day ? day : sp.to) : undefined,
  });
  const d = await insights(v.person.id, v.outlet.id, range);
  const unit = range.grain === 'day' ? 'day' : range.grain === 'week' ? 'week' : 'month';
  const before = span(d.previous.from, d.previous.to);
  const t = d.totals;
  const flowIn = d.flow.reduce((s, f) => s + f.totalIn, 0),
    flowOut = d.flow.reduce((s, f) => s + f.totalOut, 0);
  const topCost = d.spend.series
    .filter((s) => s.key !== 'purchases' && s.key !== 'other')
    .sort((a, b) => b.total - a.total)[0];
  const enough = d.salesPeriods >= 2;
  const M = (k: number | null) => (k === null ? '—' : <Money kobo={k} />);

  return (
    <>
      <PageHeader
        wide
        title="Insights"
        subtitle={`${span(range.from, range.to)}, compared with ${before}`}
        action={<ExportMenu from={range.from} to={range.to} max={day} />}
      />
      {/* One row: the periods scroll if they must; the date picker keeps its place at the end of the same rule. */}
      <div className="mb-7 flex items-center gap-4 border-b">
        <NavTabs
          label="Period"
          className="mx-0 mb-0 min-w-0 flex-1 px-0 [&>div]:border-b-0"
          items={KINDS.map((k) => ({
            href: `/insights?range=${k.kind}`,
            label: k.label,
            current: range.kind === k.kind,
          }))}
        />
        <RangePicker from={range.from} to={range.to} max={day} current={range.kind === 'custom'} />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Net sales"
          href={entriesHref({ account: '4000,4900', from: range.from, to: range.to })}
          note={<Change bp={d.tiles.netSales.changeBp} />}
        >
          <Money kobo={t.netSales} variant="stat" className={TILE} />
        </StatCard>
        <StatCard label={t.profit < 0 ? 'Loss' : 'Profit'} note={<Change bp={d.tiles.profit.changeBp} />}>
          <Money kobo={t.profit} variant="stat" className={TILE} />
        </StatCard>
        <StatCard
          label="Purchases to sales"
          href={accountHref('5000', { from: range.from, to: range.to })}
          note={
            <Change
              bp={
                t.purchaseToSalesBp !== null && d.before.purchaseToSalesBp !== null
                  ? t.purchaseToSalesBp - d.before.purchaseToSalesBp
                  : null
              }
              goodWhenUp={false}
              points
            />
          }
        >
          <span className="font-display text-xl font-semibold figures">
            {t.purchaseToSalesBp === null ? '—' : `${(t.purchaseToSalesBp / 100).toFixed(1)}%`}
          </span>
        </StatCard>
        <StatCard label="Spend per cover" note={<Change bp={d.tiles.avgSpend.changeBp} />}>
          {t.avgSpend === null ? (
            <span className="font-display text-xl font-semibold text-muted-foreground">—</span>
          ) : (
            <Money kobo={t.avgSpend} variant="stat" className={TILE} />
          )}
        </StatCard>
      </div>

      {!enough ? (
        <div className="mt-6">
          <EmptyState icon={ChartColumnIncreasing} title="Not enough to chart yet">
            Charts appear once at least two {unit}s in this range have sales in the books. Try a longer range, or come
            back after a few more days are closed.
          </EmptyState>
        </div>
      ) : null}

      <Section
        title="Growth"
        description={`Net sales are after discounts and before taxes and service charge. Purchases count as a cost when they arrive, so a week of stocking up looks costly.${d.periods.at(-1)?.partial ? ` The ${unit} still running is drawn lighter.` : ''}`}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard
            title="Net sales"
            takeaway={
              <>
                {formatRupees(t.netSales)} in this period; the grey line is {before}.
              </>
            }
            table={
              <Tbl
                head={[cap(unit), 'This period', 'Before']}
                rows={d.growth.map((g, i) => [g.label, M(g.netSales), M(d.previousGrowth[i]?.netSales ?? null)])}
                total={['Total', M(t.netSales), M(d.before.netSales)]}
              />
            }
          >
            <SalesChart
              rows={d.growth.map((g, i) => ({
                short: g.short,
                label: g.label,
                netSales: g.netSales,
                previous: d.previousGrowth[i]?.netSales ?? null,
                partial: g.partial,
              }))}
            />
          </ChartCard>
          <ChartCard
            title="Profit"
            takeaway={
              <>
                {t.profit < 0 ? <>A loss of {formatRupees(-t.profit)}</> : <>{formatRupees(t.profit)} left</>} after
                purchases and costs
                {t.serviceCharge ? <>, with {formatRupees(t.serviceCharge)} of service charge counted in</> : null}.
              </>
            }
            table={
              t.serviceCharge || d.growth.some((g) => g.serviceCharge) ? (
                <Tbl
                  head={[cap(unit), 'Net sales', 'Service charge', 'Purchases', 'Costs', 'Profit']}
                  rows={d.growth.map((g) => [
                    g.label,
                    M(g.netSales),
                    M(g.serviceCharge),
                    M(g.costOfSales),
                    M(g.operating),
                    M(g.profit),
                  ])}
                  total={['Total', M(t.netSales), M(t.serviceCharge), M(t.costOfSales), M(t.operating), M(t.profit)]}
                />
              ) : (
                <Tbl
                  head={[cap(unit), 'Net sales', 'Purchases', 'Costs', 'Profit']}
                  rows={d.growth.map((g) => [g.label, M(g.netSales), M(g.costOfSales), M(g.operating), M(g.profit)])}
                  total={['Total', M(t.netSales), M(t.costOfSales), M(t.operating), M(t.profit)]}
                />
              )
            }
          >
            <ProfitChart
              rows={d.growth.map((g) => ({ short: g.short, label: g.label, profit: g.profit, partial: g.partial }))}
            />
          </ChartCard>
          <ChartCard
            title="Where the money goes"
            className="lg:col-span-2"
            takeaway={
              <>
                Purchases were{' '}
                {t.purchaseToSalesBp === null ? 'not comparable' : `${(t.purchaseToSalesBp / 100).toFixed(1)}%`} of net
                sales{topCost ? `; ${topCost.label.toLowerCase()} was the biggest cost` : ''}.
              </>
            }
            table={
              <Tbl
                head={[cap(unit), ...d.spend.series.map((s) => s.label)]}
                rows={d.spend.rows.map((r) => [
                  r.label as string,
                  ...d.spend.series.map((s) => M(Number(r[s.key] ?? 0))),
                ])}
                total={['Total', ...d.spend.series.map((s) => M(s.total))]}
              />
            }
            footer={
              <ul className="grid gap-x-6 gap-y-1.5 border-t pt-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {d.spend.series.map((s) => (
                  <li key={s.key} className="flex items-baseline justify-between gap-3">
                    <span className="text-muted-foreground">{s.label}</span>
                    <span className="figures">
                      <Money kobo={s.total} className="font-semibold" />{' '}
                      <span className="text-muted-foreground">
                        {s.shareBp === null ? '' : `· ${(s.shareBp / 100).toFixed(1)}% of sales`}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            }
          >
            <SpendChart series={d.spend.series} rows={d.spend.rows} />
          </ChartCard>
          <ChartCard
            title="Covers and spend per cover"
            className="lg:col-span-2"
            takeaway={
              t.covers ? (
                <>
                  {t.covers.toLocaleString('en-IN')} covers, {t.avgSpend ? formatRupees(t.avgSpend) : '—'} a head on
                  average. From the POS day-end reports.
                </>
              ) : (
                <>Covers come from the POS day-end reports; none were counted in this period.</>
              )
            }
            table={
              <Tbl
                head={[cap(unit), 'Covers', 'Per cover']}
                rows={d.growth.map((g) => [g.label, g.covers?.toLocaleString('en-IN') ?? '—', M(g.avgSpend)])}
                total={['Total', t.covers?.toLocaleString('en-IN') ?? '—', M(t.avgSpend)]}
              />
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-1 text-sm font-medium text-muted-foreground">Covers</p>
                <CoversChart
                  rows={d.growth.map((g) => ({ short: g.short, label: g.label, covers: g.covers, partial: g.partial }))}
                />
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-muted-foreground">Spend per cover</p>
                <AvgSpendChart rows={d.growth.map((g) => ({ short: g.short, label: g.label, avgSpend: g.avgSpend }))} />
              </div>
            </div>
          </ChartCard>
        </div>
      </Section>

      <Section
        title="Cash flow"
        description="Money in and out of cash on hand and the bank together. Cash banked moves money between the two, so it isn’t counted."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard
            title="Money in and out"
            takeaway={
              <>
                {formatRupees(flowIn)} in, {formatRupees(flowOut)} out: {flowIn - flowOut >= 0 ? 'up' : 'down'}{' '}
                {formatRupees(Math.abs(flowIn - flowOut))}.
              </>
            }
            table={
              <Tbl
                head={[cap(unit), 'Sales', 'Cards', 'Suppliers', 'Costs', 'Other', 'Net']}
                rows={d.flow.map((f) => [
                  f.label,
                  M(f.in.sales),
                  M(f.in.cards),
                  M(-f.out.suppliers),
                  M(-f.out.costs),
                  M(f.in.otherIn - f.out.otherOut),
                  M(f.net),
                ])}
                total={[
                  'Total',
                  M(sumOf(d.flow, (f) => f.in.sales)),
                  M(sumOf(d.flow, (f) => f.in.cards)),
                  M(-sumOf(d.flow, (f) => f.out.suppliers)),
                  M(-sumOf(d.flow, (f) => f.out.costs)),
                  M(sumOf(d.flow, (f) => f.in.otherIn - f.out.otherOut)),
                  M(flowIn - flowOut),
                ]}
              />
            }
          >
            <CashFlowChart rows={d.flow} />
          </ChartCard>
          <ChartCard
            title="Cash and bank"
            takeaway={
              <>
                At the end: bank {formatRupees(d.closing.bank)}, cash on hand {formatRupees(d.closing.cash)}.
              </>
            }
            table={
              <Tbl
                head={[cap(unit), 'Bank', 'Cash on hand', 'Together']}
                rows={d.flow.map((f) => [f.label, M(f.bank), M(f.cash), M(f.bank + f.cash)])}
              />
            }
          >
            <BalanceChart rows={d.flow.map((f) => ({ short: f.short, label: f.label, cash: f.cash, bank: f.bank }))} />
          </ChartCard>
        </div>
      </Section>

      <Section
        title="Due to suppliers in the next 14 days"
        aside={d.due.length ? <Money kobo={d.dueTotal} className="font-semibold text-foreground" /> : undefined}
      >
        {d.due.length ? (
          <>
            <ListCard className="px-4">
              {d.due.slice(0, 8).map((x) => (
                <Row
                  key={x.document_id}
                  label={`${x.supplierName}${x.invoice_no ? ` ${x.invoice_no}` : ''}`}
                  note={x.due_date! < day ? `Overdue since ${longDate(x.due_date!)}` : `Due ${longDate(x.due_date!)}`}
                >
                  <Money kobo={x.outstanding} />
                </Row>
              ))}
            </ListCard>
            <LinkCard
              href="/payments"
              title="Pay suppliers"
              note={`${d.due.length} ${d.due.length === 1 ? 'bill' : 'bills'} due by ${longDate(addDaysIso(day, 14))}`}
              className="mt-3"
            />
          </>
        ) : (
          <EmptyNote icon={CalendarCheck}>Nothing falls due in the next 14 days.</EmptyNote>
        )}
      </Section>
    </>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const sumOf = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);
const addDaysIso = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
