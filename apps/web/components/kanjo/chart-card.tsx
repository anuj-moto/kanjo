'use client';
import { useState, type ReactNode } from 'react';
import { BarChart3, Table2 } from 'lucide-react';
import { cn } from 'cn';
import { Card } from '@/components/ui/card';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/**
 * A chart with its title, what it says in one line, and the same figures as a table one tap away: for anyone who
 * reads numbers better than shapes, and for every colour that isn't easy to see.
 */
export function ChartCard({
  title,
  takeaway,
  table,
  footer,
  children,
  className,
}: {
  title: string;
  takeaway?: ReactNode;
  table: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  return (
    <Card className={cn('min-w-0 gap-4 p-4 sm:p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">{title}</h3>
          {takeaway ? <p className="mt-0.5 text-sm text-muted-foreground">{takeaway}</p> : null}
        </div>
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={(v: string) => {
            if (v) setView(v as 'chart' | 'table');
          }}
          aria-label={`${title}: show as`}
          className="shrink-0 rounded-lg bg-muted p-0.5"
        >
          <ToggleGroupItem
            value="chart"
            aria-label="Show as a chart"
            className="size-8 min-w-8 rounded-md px-0 data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs pointer-coarse:size-11"
          >
            <BarChart3 aria-hidden />
          </ToggleGroupItem>
          <ToggleGroupItem
            value="table"
            aria-label="Show as a table"
            className="size-8 min-w-8 rounded-md px-0 data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs pointer-coarse:size-11"
          >
            <Table2 aria-hidden />
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {view === 'chart' ? children : <div className="-mx-1 max-h-80 overflow-auto">{table}</div>}
      {footer}
    </Card>
  );
}
