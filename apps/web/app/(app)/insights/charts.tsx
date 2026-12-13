'use client';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from 'recharts';
import { compactRupees, formatRupees } from '@kanjo/core';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';

// The owner's charts. One axis each, never two; thin lines, rounded bar ends, a quiet grid, a tooltip on every mark.
// Values arrive in paise and are drawn in rupees. Colours come from --chart-1… in a fixed order. Nothing animates: the
// figures are there at once, and nothing moves for anyone who has asked for less motion.

const rupees = (k: number) => k / 100;
/** Axis ticks: ₹38L, ₹4.8L, ₹950. The chart values are in rupees; the formatter takes paise. */
export const compact = (n: number) => compactRupees(Math.round(n * 100));
const moneyTip = (v: unknown) => formatRupees(Math.round(Number(v) * 100));
const H = 'aspect-auto h-56 w-full sm:h-64';
const axis = { tickLine: false, axisLine: false, tickMargin: 8, fontSize: 11 } as const;
const xAxis = <XAxis dataKey="short" {...axis} interval="preserveStartEnd" minTickGap={24} />;
const yMoney = <YAxis {...axis} width={52} tickFormatter={(v: number) => compact(v)} />;
const grid = <CartesianGrid vertical={false} strokeDasharray="3 3" />;
const labelOf = (_: unknown, p: readonly { payload?: { label?: string } }[]) => p?.[0]?.payload?.label ?? '';

export function SalesChart({
  rows,
}: {
  rows: { short: string; label: string; netSales: number; previous: number | null; partial?: boolean }[];
}) {
  const config = {
    netSales: { label: 'This period', color: 'var(--chart-1)' },
    previous: { label: 'The period before', color: 'var(--chart-muted)' },
    sofar: { label: 'So far', color: 'var(--chart-1)' },
  } satisfies ChartConfig;
  // The period still running is drawn dashed from the last full one, so an unfinished week never reads as a fall.
  const data = rows.map((r, i) => ({
    ...r,
    previous: r.previous === null ? null : rupees(r.previous),
    netSales: r.partial && i === rows.length - 1 ? null : rupees(r.netSales),
    sofar: rows.at(-1)?.partial && i >= rows.length - 2 ? rupees(r.netSales) : null,
  }));
  return (
    <ChartContainer config={config} className={H}>
      <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <defs>
          <linearGradient id="fill-sales" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-netSales)" stopOpacity={0.22} />
            <stop offset="95%" stopColor="var(--color-netSales)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        {grid}
        {xAxis}
        {yMoney}
        <ChartTooltip
          cursor
          content={
            <ChartTooltipContent
              labelFormatter={labelOf}
              formatter={(v, n, item) =>
                n === 'sofar' && item.payload?.netSales !== null ? null : (
                  <>
                    <span className="text-muted-foreground">{config[n as keyof typeof config]?.label}</span>
                    <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                  </>
                )
              }
            />
          }
        />
        <Area
          isAnimationActive={false}
          dataKey="previous"
          type="monotone"
          stroke="var(--color-previous)"
          strokeWidth={2}
          strokeDasharray="4 4"
          fill="none"
          dot={false}
          activeDot={false}
        />
        <Area
          isAnimationActive={false}
          dataKey="netSales"
          type="monotone"
          stroke="var(--color-netSales)"
          strokeWidth={2}
          fill="url(#fill-sales)"
          dot={false}
          activeDot={{ r: 4 }}
        />
        <Line
          isAnimationActive={false}
          dataKey="sofar"
          type="monotone"
          stroke="var(--color-sofar)"
          strokeWidth={2}
          strokeDasharray="3 4"
          dot={false}
          activeDot={{ r: 4 }}
          legendType="none"
        />
        <ChartLegend content={<ChartLegendContent />} />
      </AreaChart>
    </ChartContainer>
  );
}

export function ProfitChart({ rows }: { rows: { short: string; label: string; profit: number; partial?: boolean }[] }) {
  const config = { profit: { label: 'Profit', color: 'var(--chart-1)' } } satisfies ChartConfig;
  const data = rows.map((r) => ({ ...r, profit: rupees(r.profit) }));
  return (
    <ChartContainer config={config} className={H}>
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        {yMoney}
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          cursor={{ fill: 'var(--muted)' }}
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={labelOf}
              formatter={(v) => (
                <>
                  <span className="text-muted-foreground">{Number(v) < 0 ? 'Loss' : 'Profit'}</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(Math.abs(Number(v)))}</span>
                </>
              )}
            />
          }
        />
        <Bar isAnimationActive={false} dataKey="profit" radius={4} maxBarSize={36}>
          {data.map((d) => (
            <Cell
              key={d.short + d.label}
              fill={d.profit < 0 ? 'var(--chart-2)' : 'var(--chart-1)'}
              fillOpacity={d.partial ? 0.45 : 1}
            />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

const SERIES = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

export function SpendChart({
  series,
  rows,
}: {
  series: { key: string; label: string }[];
  rows: Record<string, number | string>[];
}) {
  const config = Object.fromEntries(
    series.map((s, i) => [s.key, { label: s.label, color: SERIES[i] }]),
  ) satisfies ChartConfig;
  const data = rows.map((r) =>
    Object.fromEntries(
      Object.entries(r).map(([k, v]) => [k, typeof v === 'number' && k !== 'partial' ? rupees(v) : v]),
    ),
  );
  return (
    <ChartContainer config={config} className={H}>
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        {yMoney}
        <ChartTooltip
          cursor={{ fill: 'var(--muted)' }}
          content={
            <ChartTooltipContent
              labelFormatter={labelOf}
              formatter={(v, n, item) => (
                <>
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: item.color }} />
                  <span className="text-muted-foreground">{config[n as string]?.label}</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                </>
              )}
            />
          }
        />
        {series.map((s, i) => (
          <Bar
            isAnimationActive={false}
            key={s.key}
            dataKey={s.key}
            stackId="spend"
            fill={`var(--color-${s.key})`}
            stroke="var(--card)"
            strokeWidth={1.5}
            maxBarSize={36}
            radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
          >
            {data.map((d, j) => (
              <Cell key={j} fillOpacity={d.partial ? 0.45 : 1} />
            ))}
          </Bar>
        ))}
        <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
      </BarChart>
    </ChartContainer>
  );
}

export function CoversChart({
  rows,
}: {
  rows: { short: string; label: string; covers: number | null; partial?: boolean }[];
}) {
  const config = { covers: { label: 'Covers', color: 'var(--chart-1)' } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} className="aspect-auto h-44 w-full">
      <BarChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        <YAxis {...axis} width={44} allowDecimals={false} tickFormatter={(v: number) => v.toLocaleString('en-IN')} />
        <ChartTooltip
          cursor={{ fill: 'var(--muted)' }}
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={labelOf}
              formatter={(v) => (
                <>
                  <span className="text-muted-foreground">Covers</span>
                  <span className="ml-auto font-semibold figures">
                    {v === null ? 'Not counted' : Number(v).toLocaleString('en-IN')}
                  </span>
                </>
              )}
            />
          }
        />
        <Bar isAnimationActive={false} dataKey="covers" fill="var(--color-covers)" radius={4} maxBarSize={28}>
          {rows.map((d, j) => (
            <Cell key={j} fillOpacity={d.partial ? 0.45 : 1} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

export function AvgSpendChart({ rows }: { rows: { short: string; label: string; avgSpend: number | null }[] }) {
  const config = { avgSpend: { label: 'Average spend', color: 'var(--chart-1)' } } satisfies ChartConfig;
  const data = rows.map((r) => ({ ...r, avgSpend: r.avgSpend === null ? null : rupees(r.avgSpend) }));
  return (
    <ChartContainer config={config} className="aspect-auto h-44 w-full">
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        {yMoney}
        <ChartTooltip
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={labelOf}
              formatter={(v) => (
                <>
                  <span className="text-muted-foreground">Per cover</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                </>
              )}
            />
          }
        />
        <Line
          isAnimationActive={false}
          dataKey="avgSpend"
          type="monotone"
          stroke="var(--color-avgSpend)"
          strokeWidth={2}
          dot={{ r: 3 }}
          activeDot={{ r: 5 }}
          connectNulls
        />
      </LineChart>
    </ChartContainer>
  );
}

interface FlowRow {
  short: string;
  label: string;
  totalIn: number;
  totalOut: number;
  net: number;
  partial?: boolean;
}

export function CashFlowChart({ rows }: { rows: FlowRow[] }) {
  const config = {
    in: { label: 'Money in', color: 'var(--chart-1)' },
    out: { label: 'Money out', color: 'var(--chart-2)' },
  } satisfies ChartConfig;
  const data = rows.map((r) => ({
    short: r.short,
    label: r.label,
    partial: r.partial,
    in: rupees(r.totalIn),
    out: -rupees(r.totalOut),
    net: rupees(r.net),
  }));
  return (
    <ChartContainer config={config} className={H}>
      <BarChart data={data} stackOffset="sign" margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        {yMoney}
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          cursor={{ fill: 'var(--muted)' }}
          content={({ active, payload }) => {
            const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
            if (!active || !p) return null;
            return (
              <div className="grid min-w-[11rem] gap-1.5 rounded-xl border bg-popover px-3 py-2 text-[0.8125rem] text-popover-foreground shadow-lg">
                <div className="font-medium">{p.label}</div>
                {[
                  ['Money in', p.in, 'var(--chart-1)'],
                  ['Money out', -p.out, 'var(--chart-2)'],
                ].map(([k, v, c]) => (
                  <div key={k as string} className="flex items-center gap-2">
                    <span className="size-2.5 rounded-[3px]" style={{ background: c as string }} />
                    <span className="text-muted-foreground">{k}</span>
                    <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                  </div>
                ))}
                <div className="flex items-center gap-2 border-t pt-1.5">
                  <span className="text-muted-foreground">Net</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(p.net)}</span>
                </div>
              </div>
            );
          }}
        />
        <Bar
          isAnimationActive={false}
          dataKey="in"
          stackId="flow"
          fill="var(--color-in)"
          radius={[4, 4, 0, 0]}
          maxBarSize={32}
        >
          {data.map((d, j) => (
            <Cell key={j} fillOpacity={d.partial ? 0.45 : 1} />
          ))}
        </Bar>
        <Bar
          isAnimationActive={false}
          dataKey="out"
          stackId="flow"
          fill="var(--color-out)"
          radius={[0, 0, 4, 4]}
          maxBarSize={32}
        >
          {data.map((d, j) => (
            <Cell key={j} fillOpacity={d.partial ? 0.45 : 1} />
          ))}
        </Bar>
        <ChartLegend content={<ChartLegendContent />} />
      </BarChart>
    </ChartContainer>
  );
}

export function BalanceChart({ rows }: { rows: { short: string; label: string; cash: number; bank: number }[] }) {
  const config = {
    bank: { label: 'Bank', color: 'var(--chart-1)' },
    cash: { label: 'Cash on hand', color: 'var(--chart-3)' },
  } satisfies ChartConfig;
  const data = rows.map((r) => ({ ...r, bank: rupees(r.bank), cash: rupees(r.cash) }));
  return (
    <ChartContainer config={config} className={H}>
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {grid}
        {xAxis}
        {yMoney}
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={labelOf}
              formatter={(v, n, item) => (
                <>
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: item.color }} />
                  <span className="text-muted-foreground">{config[n as keyof typeof config]?.label}</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                </>
              )}
            />
          }
        />
        <Line
          isAnimationActive={false}
          dataKey="bank"
          type="monotone"
          stroke="var(--color-bank)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4 }}
        />
        <Line
          isAnimationActive={false}
          dataKey="cash"
          type="monotone"
          stroke="var(--color-cash)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4 }}
        />
        <ChartLegend content={<ChartLegendContent />} />
      </LineChart>
    </ChartContainer>
  );
}

/** Today's 14-day sparkline: no axes, one line, a tooltip. */
export function Sparkline({
  rows,
  gilt,
}: {
  rows: { short: string; netSales: number }[];
  /** On the cover: the line in the cover's one metal, not a chart colour. */ gilt?: boolean;
}) {
  const config = {
    netSales: { label: 'Net sales', color: gilt ? 'var(--gilt)' : 'var(--chart-1)' },
  } satisfies ChartConfig;
  const fill = gilt ? 'fill-spark-gilt' : 'fill-spark';
  const data = rows.map((r) => ({ ...r, label: r.short, netSales: rupees(r.netSales) }));
  return (
    <ChartContainer config={config} className="aspect-auto h-14 w-full">
      <AreaChart data={data} margin={{ left: 2, right: 2, top: 4, bottom: 2 }}>
        <defs>
          <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-netSales)" stopOpacity={0.25} />
            <stop offset="95%" stopColor="var(--color-netSales)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={labelOf}
              formatter={(v) => (
                <>
                  <span className="text-muted-foreground">Net sales</span>
                  <span className="ml-auto font-semibold figures">{moneyTip(v)}</span>
                </>
              )}
            />
          }
        />
        <Area
          isAnimationActive={false}
          dataKey="netSales"
          type="monotone"
          stroke="var(--color-netSales)"
          strokeWidth={gilt ? 1.5 : 2}
          fill={`url(#${fill})`}
          dot={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}
