'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Camera,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Info,
  Keyboard,
  Lock,
  LoaderCircle,
  Search,
} from 'lucide-react';
import { cn } from 'cn';
import { formatRupees } from '@kanjo/core';
import { Avatar } from '@/components/kanjo/brand';
import {
  DetailsFields,
  LinesEditor,
  kobo,
  linesTotal,
  usedLines,
  type LineInput,
} from '@/components/kanjo/bill/fields';
import { initials } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { shrinkPhoto } from './photo';
import type { Draft, ExpectedItem, Photo, PhotoKind, Step } from './state';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';

export interface Supplier {
  id: string;
  name: string;
}

function PhotoTile({
  kind,
  label,
  photo,
  onPhoto,
}: {
  kind: PhotoKind;
  label: string;
  photo: Photo | null;
  onPhoto: (kind: PhotoKind, file: File) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <label
      className={cn(
        'relative grid aspect-[3/4] cursor-pointer place-items-center overflow-hidden rounded-xl border-2 bg-card text-center has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
        photo
          ? photo.upload === 'failed'
            ? 'border-destructive'
            : 'border-transparent'
          : 'border-dashed border-input/60 hover:border-foreground/25 hover:bg-accent/40',
      )}
    >
      <input
        type="file"
        name={kind === 'billPhoto' ? 'billPhoto' : 'goodsPhoto'}
        accept="image/*"
        capture="environment"
        className="sr-only"
        aria-label={photo ? `Retake the ${label.toLowerCase()} photo` : `Take the ${label.toLowerCase()} photo`}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true);
          onPhoto(kind, await shrinkPhoto(file));
          setBusy(false);
        }}
      />
      {photo ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- a local blob URL, nothing to optimise */}
          <img src={photo.url} alt={`${label} photo`} className="absolute inset-0 size-full object-cover" />
          <span className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 rounded-lg bg-black/65 px-2.5 py-1.5 text-sm font-medium text-white">
            {photo.upload === 'saving' ? (
              <span className="flex items-center gap-1">
                <LoaderCircle aria-hidden className="size-4 animate-spin" />
                Saving
              </span>
            ) : photo.upload === 'saved' ? (
              <span className="flex items-center gap-1">
                <CircleCheck aria-hidden className="size-4" />
                Kept
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <CircleAlert aria-hidden className="size-4" />
                Not kept
              </span>
            )}
            <span>Retake</span>
          </span>
        </>
      ) : busy ? (
        <Spinner aria-label="Preparing the photo" className="size-7 text-muted-foreground" />
      ) : (
        <span className="flex flex-col items-center gap-2 p-3">
          <span className="grid size-12 place-items-center rounded-md bg-muted text-foreground">
            <Camera aria-hidden className="size-6" />
          </span>
          <span className="font-semibold">{label} photo</span>
          <span className="text-sm text-muted-foreground">Tap to take it</span>
        </span>
      )}
    </label>
  );
}

export function PhotosStep({ draft, onPhoto }: { draft: Draft; onPhoto: (kind: PhotoKind, file: File) => void }) {
  const failed = [draft.billPhoto, draft.goodsPhoto].find((p) => p?.upload === 'failed');
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <PhotoTile kind="billPhoto" label="Bill" photo={draft.billPhoto} onPhoto={onPhoto} />
        <PhotoTile kind="goodsPhoto" label="Goods" photo={draft.goodsPhoto} onPhoto={onPhoto} />
      </div>
      {failed ? (
        <Notice tone="stop" className="mt-3">
          {failed.error ?? 'The photo wasn’t kept. Take it again.'}
        </Notice>
      ) : null}
      <p className="mt-3 flex gap-2 text-sm text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        Photos are kept with the bill. Only the people who check bills can see them.
      </p>
      <Link
        href="/record?type=bill"
        className="mt-5 flex items-center gap-3 rounded-2xl bg-card px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-accent/40"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
          <Keyboard aria-hidden className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">No photo? Type the bill in</span>
          <span className="block text-sm text-muted-foreground">
            It waits for the GM before it goes into the books.
          </span>
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      </Link>
    </>
  );
}

export function TotalStep({
  value,
  locked,
  onChange,
  onEnter,
}: {
  value: string;
  locked: boolean;
  onChange: (v: string) => void;
  onEnter: () => void;
}) {
  const parsed = kobo(value);
  return (
    <>
      <div className="rounded-2xl bg-card p-5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20">
        <label htmlFor="typedTotal" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
          {locked ? <Lock aria-hidden className="size-3.5" /> : null}Total on the paper
        </label>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span aria-hidden className="text-3xl font-semibold text-muted-foreground">
            ₹
          </span>
          <input
            id="typedTotal"
            inputMode="decimal"
            enterKeyHint="next"
            autoComplete="off"
            autoFocus={!locked}
            placeholder="0"
            readOnly={locked}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onEnter();
              }
            }}
            className="w-full min-w-0 bg-transparent text-5xl font-semibold tracking-[-0.035em] figures outline-none placeholder:text-muted-foreground/30 read-only:text-muted-foreground"
          />
        </div>
      </div>
      <p className="mt-3 min-h-6 text-sm" aria-live="polite">
        {locked ? (
          <Status tone="quiet" icon={Lock}>
            Locked once the reading was shown
          </Status>
        ) : !value.trim() ? (
          <span className="text-muted-foreground">
            Commas are fine. Don&apos;t round it. Claude&apos;s reading appears only after this.
          </span>
        ) : parsed !== null ? (
          <Status tone="ok">Reads as {formatRupees(parsed)}</Status>
        ) : (
          <Status tone="stop">Unclear. Type it as printed, like 86,500</Status>
        )}
      </p>
    </>
  );
}

export function SupplierStep({
  suppliers,
  selected,
  printed,
  onPick,
}: {
  suppliers: Supplier[];
  selected: string | null;
  printed: string | null;
  onPick: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const shown = suppliers.filter((s) => s.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="space-y-3">
      {printed ? (
        <p className="rounded-xl bg-muted/70 px-4 py-3 text-sm">
          The bill says <span className="font-semibold">&ldquo;{printed}&rdquo;</span>. Pick who that is.
        </p>
      ) : null}
      {suppliers.length > 6 ? (
        <div className="relative">
          <Search aria-hidden className="absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Find a supplier"
            placeholder="Find a supplier"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-11"
          />
        </div>
      ) : null}
      <ul className="divide-y overflow-hidden rounded-2xl bg-card">
        {shown.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => onPick(s.id)}
              aria-pressed={selected === s.id}
              className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-accent/50 aria-pressed:bg-accent/60"
            >
              <Avatar text={initials(s.name)} />
              <span className="flex-1 font-medium">{s.name}</span>
              {selected === s.id ? (
                <Check aria-hidden className="size-5 text-foreground" />
              ) : (
                <ChevronRight aria-hidden className="size-5 text-muted-foreground" />
              )}
            </button>
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="px-4 py-6 text-center text-muted-foreground">No supplier matches &ldquo;{q}&rdquo;.</li>
        ) : null}
      </ul>
    </div>
  );
}

export function DetailsStep({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
  return (
    <DetailsFields
      value={draft}
      onChange={onChange}
      marks={draft.reading ? { invoiceNo: draft.reading.invoiceNo, billDate: draft.reading.billDate } : {}}
    />
  );
}

export function LinesStep({ draft, onLines }: { draft: Draft; onLines: (lines: LineInput[]) => void }) {
  return (
    <LinesEditor
      lines={draft.lines}
      total={kobo(draft.typedTotal)}
      onLines={onLines}
      {...(draft.reading ? { marks: draft.reading.lines } : {})}
    />
  );
}

function ReviewRow({ label, children, onEdit }: { label: string; children: ReactNode; onEdit?: () => void }) {
  return (
    <div className="flex items-center gap-3 border-b px-4 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-muted-foreground">{label}</div>
        <div className="mt-0.5 font-medium">{children}</div>
      </div>
      {onEdit ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-brand"
          onClick={onEdit}
          aria-label={`Edit ${label.toLowerCase()}`}
        >
          Edit
        </Button>
      ) : null}
    </div>
  );
}

export function ReviewStep({
  draft,
  supplierName,
  order,
  onEdit,
}: {
  draft: Draft;
  supplierName: string;
  order: ExpectedItem | null;
  onEdit: (step: Step) => void;
}) {
  const total = kobo(draft.typedTotal);
  const used = usedLines(draft.lines);
  const billDate = draft.billDate
    ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${draft.billDate}T00:00:00Z`),
      )
    : 'Not given';
  const [read1, read2] = draft.reading?.totals ?? [null, null];
  return (
    <div className="overflow-hidden rounded-2xl bg-card">
      {order ? (
        <ReviewRow label="Supplier and order" onEdit={() => onEdit('photos')}>
          {supplierName}
          <span className="mt-0.5 block text-sm font-normal text-muted-foreground">
            {order.standing ? 'Standing order' : 'Today’s order'},{' '}
            {order.priced ? (
              <>
                should cost <Money kobo={order.total} />
              </>
            ) : (
              'not fully priced'
            )}
          </span>
        </ReviewRow>
      ) : (
        <ReviewRow label="Supplier" onEdit={() => onEdit('supplier')}>
          {supplierName}
        </ReviewRow>
      )}
      <ReviewRow label="Photos">
        <span className="flex gap-2 pt-1">
          {[draft.billPhoto, draft.goodsPhoto].map((p, i) =>
            p ? (
              // eslint-disable-next-line @next/next/no-img-element -- local blob URL
              <img
                key={i}
                src={p.url}
                alt={i === 0 ? 'Bill photo' : 'Goods photo'}
                className="size-14 rounded-lg object-cover"
              />
            ) : (
              <span
                key={i}
                className="grid size-14 place-items-center rounded-lg bg-muted text-xs text-muted-foreground"
              >
                Missing
              </span>
            ),
          )}
        </span>
      </ReviewRow>
      <ReviewRow label="Total on the bill">
        {total !== null ? <Money kobo={total} className="text-lg font-semibold" /> : 'Not given'}
        {draft.reader === 'on' ? (
          <span className="mt-1 block text-sm font-normal text-muted-foreground">
            You typed {total !== null ? formatRupees(total) : 'nothing'}. Reading 1:{' '}
            {read1 !== null ? formatRupees(read1) : 'unclear'}. Reading 2:{' '}
            {read2 !== null ? formatRupees(read2) : 'unclear'}.
          </span>
        ) : null}
      </ReviewRow>
      <ReviewRow label="Paid" onEdit={() => onEdit('details')}>
        {draft.mode === 'credit' ? 'On credit' : draft.mode === 'cash' ? 'Cash, from the cash counter' : 'Not given'}
      </ReviewRow>
      <ReviewRow label="Invoice number" onEdit={() => onEdit('details')}>
        {draft.noInvoiceNo ? 'None printed' : draft.invoiceNo.trim().toUpperCase() || 'Not given'}
      </ReviewRow>
      <ReviewRow label="Date on the bill" onEdit={() => onEdit('details')}>
        {billDate}
      </ReviewRow>
      <ReviewRow label="Lines" onEdit={() => onEdit('lines')}>
        {used.length ? (
          <>
            {used.length} {used.length === 1 ? 'line' : 'lines'}, <Money kobo={linesTotal(draft.lines)} />
          </>
        ) : (
          'None'
        )}
        {used.length && total !== null && linesTotal(draft.lines) !== total ? (
          <Status tone="stop" className="mt-1 flex text-sm">
            Doesn&apos;t match the total
          </Status>
        ) : null}
      </ReviewRow>
    </div>
  );
}
