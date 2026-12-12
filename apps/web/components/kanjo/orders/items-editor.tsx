'use client';
import { Plus, Trash2, TriangleAlert } from 'lucide-react';
import { formatRupees, itemKey } from '@kanjo/core';
import { Money } from '@/components/kanjo/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

// What to order from one supplier: an item and a quantity per row. Prices aren't typed here: each line is priced by
// code from the last approved price of the same item, so the estimate below is what the order will carry.

export interface ItemRow {
  item: string;
  qty: string;
  unclear?: boolean;
}
export const blankItem = (): ItemRow => ({ item: '', qty: '' });
export const usedItems = (rows: ItemRow[]) => rows.filter((r) => r.item.trim() || r.qty.trim());
const qtyOk = (q: string) => /^\d+(\.\d{1,3})?$/.test(q.trim()) && Number(q) > 0;
export const itemIssue = (r: ItemRow) =>
  !r.item.trim()
    ? 'Say what the item is.'
    : !qtyOk(r.qty)
      ? `The quantity "${r.qty}" is unclear. Use a number like 12 or 4.5.`
      : null;

/** The estimate from last approved prices, and how many items have no price yet. */
export function estimate(rows: ItemRow[], prices: Record<string, number>) {
  let total = 0,
    unpriced = 0;
  for (const r of usedItems(rows)) {
    const p = prices[itemKey(r.item)];
    if (p === undefined || !qtyOk(r.qty)) unpriced++;
    else total += Math.round(p * Number(r.qty));
  }
  return { total, unpriced };
}

export function ItemsEditor({
  rows,
  onRows,
  prices,
  label,
}: {
  rows: ItemRow[];
  onRows: (rows: ItemRow[]) => void;
  prices: Record<string, number>;
  label: string;
}) {
  const set = (i: number, patch: Partial<ItemRow>) =>
    onRows(rows.map((r, j) => (j === i ? { ...r, ...patch, unclear: false } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => {
        const used = !!(r.item.trim() || r.qty.trim());
        const issue = used ? itemIssue(r) : null;
        const price = r.item.trim() ? prices[itemKey(r.item)] : undefined;
        return (
          <div key={i}>
            <div className="flex items-center gap-2">
              <Input
                aria-label={`${label}, item ${i + 1}`}
                placeholder="Item, like Tomatoes (basket)"
                value={r.item}
                className={`min-w-0 flex-1 ${r.unclear ? 'border-warning ring-[3px] ring-warning/20' : ''}`}
                onChange={(e) => set(i, { item: e.target.value })}
              />
              <Input
                aria-label={`${label}, item ${i + 1} quantity`}
                placeholder="Qty"
                inputMode="decimal"
                value={r.qty}
                className={`w-20 shrink-0 px-3 figures ${r.unclear ? 'border-warning ring-[3px] ring-warning/20' : ''}`}
                onChange={(e) => set(i, { qty: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove item ${i + 1}`}
                className="shrink-0 text-muted-foreground hover:bg-danger-soft hover:text-destructive"
                onClick={() => onRows(rows.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
            {issue && r.item.trim() && r.qty.trim() ? (
              <p className="mt-1 text-sm text-destructive">{issue}</p>
            ) : r.unclear ? (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-warning">
                <TriangleAlert aria-hidden className="size-4" />
                Check the quantity: it wasn&apos;t clear in the message.
              </p>
            ) : r.item.trim() ? (
              <p className="mt-1 px-1 text-sm text-muted-foreground">
                {price === undefined ? (
                  'New item: no price yet'
                ) : qtyOk(r.qty) ? (
                  <>
                    {formatRupees(price)} each, <Money kobo={Math.round(price * Number(r.qty))} />
                  </>
                ) : (
                  `${formatRupees(price)} each`
                )}
              </p>
            ) : null}
          </div>
        );
      })}
      <Button
        type="button"
        variant="outline"
        className="w-full border-dashed"
        onClick={() => onRows([...rows, blankItem()])}
      >
        <Plus aria-hidden />
        Add an item
      </Button>
    </div>
  );
}
