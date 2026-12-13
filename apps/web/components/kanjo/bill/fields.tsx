'use client';
import { Banknote, CalendarClock, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { formatRupees } from '@kanjo/core';
import type { Filled, PrefillLine } from '@kanjo/reader';
import { Money } from '@/components/kanjo/money';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { blankLine, lineIssue, linesTotal, usedLines, type LineInput } from './lines';
import { DateField } from '@/components/kanjo/date-field';

// The editable parts of a bill, shared by Receive and the GM's fix form. Where Claude couldn't read a value clearly,
// or the two readings differ, the field says so and shows what the paper printed.

export interface DetailsValue {
  mode: 'credit' | 'cash' | null;
  invoiceNo: string;
  noInvoiceNo: boolean;
  billDate: string;
}
export { blankLine, kobo, lineIssue, linesTotal, usedLines, type LineInput } from './lines';

/** Shown under a field Claude couldn't read clearly. */
export function CheckOnPaper({ filled }: { filled: Filled | undefined }) {
  if (!filled || filled.mark === 'read' || filled.mark === 'absent') return null;
  return (
    <p className="mt-1.5 flex items-start gap-1.5 text-sm text-warning">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {filled.mark === 'disagree' ? 'The two readings differ here. ' : 'Hard to read on the photo. '}Check this on the
        paper.
        {filled.snippet ? (
          <span className="block text-muted-foreground">The bill shows: &ldquo;{filled.snippet}&rdquo;</span>
        ) : null}
      </span>
    </p>
  );
}
const flaggedRing = (f: Filled | undefined) =>
  f && (f.mark === 'unclear' || f.mark === 'disagree') ? 'border-warning ring-[3px] ring-warning/20' : '';

export function DetailsFields({
  value,
  onChange,
  marks,
}: {
  value: DetailsValue;
  onChange: (patch: Partial<DetailsValue>) => void;
  marks?: { invoiceNo?: Filled; billDate?: Filled };
}) {
  const item =
    'h-auto flex-1 flex-col items-start gap-1 rounded-2xl bg-card px-4 py-3.5 text-left hover:bg-accent/50 hover:text-foreground data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:ring-1 data-[state=on]:ring-primary';
  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-2 font-semibold">How was it paid?</legend>
        <ToggleGroup
          type="single"
          spacing={3}
          value={value.mode ?? ''}
          onValueChange={(v) => {
            if (v) onChange({ mode: v as 'credit' | 'cash' });
          }}
          className="flex w-full"
        >
          <ToggleGroupItem value="credit" className={item}>
            <span className="flex items-center gap-2 text-base font-semibold">
              <CalendarClock aria-hidden className="size-5" />
              Credit
            </span>
            <span className="text-sm font-normal text-muted-foreground">Pay the supplier later</span>
          </ToggleGroupItem>
          <ToggleGroupItem value="cash" className={item}>
            <span className="flex items-center gap-2 text-base font-semibold">
              <Banknote aria-hidden className="size-5" />
              Cash
            </span>
            <span className="text-sm font-normal text-muted-foreground">Paid from the cash counter</span>
          </ToggleGroupItem>
        </ToggleGroup>
      </fieldset>

      <div>
        <Label htmlFor="invoiceNo" className="text-base font-semibold">
          Invoice number
        </Label>
        <Input
          id="invoiceNo"
          className={`mt-2 uppercase placeholder:normal-case ${flaggedRing(marks?.invoiceNo)}`}
          autoCapitalize="characters"
          autoComplete="off"
          placeholder="As printed, like INV-4471"
          disabled={value.noInvoiceNo}
          value={value.noInvoiceNo ? '' : value.invoiceNo}
          onChange={(e) => onChange({ invoiceNo: e.target.value })}
        />
        <CheckOnPaper filled={marks?.invoiceNo} />
        <label className="mt-3 flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-2.5">
          <span>No invoice number printed</span>
          <Switch checked={value.noInvoiceNo} onCheckedChange={(on) => onChange({ noInvoiceNo: on })} />
        </label>
      </div>

      <div>
        <Label htmlFor="billDate" className="text-base font-semibold">
          Date on the bill
        </Label>
        <DateField
          id="billDate"
          className={`mt-2 ${flaggedRing(marks?.billDate)}`}
          value={value.billDate}
          onChange={(d) => onChange({ billDate: d })}
        />
        <CheckOnPaper filled={marks?.billDate} />
      </div>
    </div>
  );
}

export function LinesEditor({
  lines,
  total,
  onLines,
  marks,
}: {
  lines: LineInput[];
  total: number | null;
  onLines: (lines: LineInput[]) => void;
  marks?: PrefillLine[];
}) {
  const set = (i: number, k: keyof LineInput, v: string) =>
    onLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const used = usedLines(lines);
  const sum = linesTotal(lines);
  return (
    <div className="space-y-3">
      {lines.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card/50 px-4 py-6 text-center text-muted-foreground">
          No lines yet. Add them if the bill lists items, or skip this step.
        </p>
      ) : null}
      {lines.map((l, i) => {
        const issue = lineIssue(l);
        const m = marks?.[i];
        const flagged = m
          ? [m.item, m.qty, m.unitPrice, m.amount].find((f) => f.mark === 'unclear' || f.mark === 'disagree')
          : undefined;
        return (
          <div key={i} className={`space-y-3 rounded-2xl bg-card p-5 ${flagged ? 'border-warning' : ''}`}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-muted-foreground">Line {i + 1}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove line ${i + 1}`}
                className="text-muted-foreground hover:bg-danger-soft hover:text-destructive"
                onClick={() => onLines(lines.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
            <Input
              aria-label={`Line ${i + 1} item`}
              placeholder="Item, like Tomatoes (kg)"
              value={l.item}
              onChange={(e) => set(i, 'item', e.target.value)}
              className={flaggedRing(m?.item)}
            />
            <div className="grid grid-cols-3 gap-2">
              <Input
                aria-label={`Line ${i + 1} quantity`}
                placeholder="Qty"
                inputMode="decimal"
                className={`px-3 figures ${flaggedRing(m?.qty)}`}
                value={l.qty}
                onChange={(e) => set(i, 'qty', e.target.value)}
              />
              <Input
                aria-label={`Line ${i + 1} unit price`}
                placeholder="Price"
                inputMode="decimal"
                className={`px-3 figures ${flaggedRing(m?.unitPrice)}`}
                value={l.unitPrice}
                onChange={(e) => set(i, 'unitPrice', e.target.value)}
              />
              <Input
                aria-label={`Line ${i + 1} amount`}
                placeholder="Amount"
                inputMode="decimal"
                className={`px-3 figures ${flaggedRing(m?.amount)}`}
                value={l.amount}
                onChange={(e) => set(i, 'amount', e.target.value)}
              />
            </div>
            {issue ? <p className="text-sm text-destructive">{issue}</p> : <CheckOnPaper filled={flagged} />}
          </div>
        );
      })}
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="w-full border-dashed"
        onClick={() => onLines([...lines, blankLine()])}
      >
        <Plus aria-hidden />
        Add a line
      </Button>
      {used.length ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/70 px-4 py-3">
          <span>
            Lines add to <Money kobo={sum} className="font-semibold" />
          </span>
          {/* GST bills print tax (and any discount, freight or round-off) below the lines, so a gap is not an error here: the checks weigh it. */}
          {total !== null ? (
            sum === total ? (
              <Status tone="ok">Matches the total</Status>
            ) : (
              <Status tone="wait">
                The total is {formatRupees(total)}. Check any tax, discount or freight on the bill.
              </Status>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
