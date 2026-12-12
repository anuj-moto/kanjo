'use client';
import { Notice } from '@/components/kanjo/notice';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  CircleCheck,
  FileText,
  FileUp,
  HandCoins,
  Lock,
  LoaderCircle,
  Mail,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  type Channel,
  CHANNELS,
  CHANNEL_NAMES,
  billsTotal,
  channelProblems,
  dayName,
  formatRupees,
  kobo as paise,
  moneyParts,
  parsePosText,
  perCover,
  readGross,
  reportNetSales,
} from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/kanjo/bill/lines';
import { Money } from '@/components/kanjo/money';
import { MoneyInput } from '@/components/kanjo/money-input';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ActResult } from '@/server/close';
import {
  approveCashDifference,
  buildSalesReport,
  closeTheDay,
  enterSettlement,
  enterUpiSettlement,
  giveVoidReason,
  payOutTips,
  readUploadedReport,
  saveBanking,
  saveCashNote,
  saveCount,
  saveSalesReport,
  saveSlip,
  splitSalesReport,
} from './actions';
import { newKey, shrinkPhoto } from '../receive/_flow/photo';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { Disclosure } from '@/components/kanjo/disclosure';

const area = 'mt-2';

function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (work: () => Promise<ActResult | { ok: boolean; message?: string }>, success?: string) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await work();
        if (!r.ok) {
          setProblem((r as { message: string }).message);
          return;
        }
        if (success) toast.success(success);
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, run };
}
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="mt-2 text-sm font-medium text-destructive">
      {text}
    </p>
  ) : null;

function Amount({
  id,
  label,
  value,
  onChange,
  big,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  big?: boolean;
}) {
  return (
    <div>
      <Label htmlFor={id} className="font-semibold">
        {label}
      </Label>
      <MoneyInput
        id={id}
        placeholder="0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-2"
        size={big ? 'lg' : 'default'}
      />
    </div>
  );
}

// transfer is bank transfers only here: UPI has its own field, and the server adds the two for the report.
type Fields = {
  gross: string;
  discounts: string;
  cgst: string;
  sgst: string;
  vat: string;
  service: string;
  covers: string;
  bills: string;
  card: string;
  cash: string;
  upi: string;
  transfer: string;
  guestCredit: string;
  swiggy: string;
  zomato: string;
  district: string;
};
const blank: Fields = {
  gross: '',
  discounts: '',
  cgst: '',
  sgst: '',
  vat: '',
  service: '',
  covers: '',
  bills: '',
  card: '',
  cash: '',
  upi: '',
  transfer: '',
  guestCredit: '',
  swiggy: '',
  zomato: '',
  district: '',
};
type ChannelFields = Record<Channel, { sales: string; orders: string }>;
const noChannels = (): ChannelFields =>
  Object.fromEntries(CHANNELS.map((c) => [c, { sales: '', orders: '' }])) as ChannelFields;
const PAYMENTS = ['card', 'cash', 'upi', 'transfer', 'guestCredit', 'swiggy', 'zomato', 'district'] as const;
const show = (k: number | null) =>
  k === null ? '' : (({ sign, whole, fraction }) => `${sign}${whole}${fraction ? `.${fraction}` : ''}`)(moneyParts(k));

export interface EmailedReport {
  id: number;
  at: string;
  fileName: string | null;
  text: string | null;
}

/**
 * The POS day-end report: by email, uploaded or pasted (code reads it; the GM checks every figure), or typed from the
 * printout. Gross may be printed with or before tax; the summary says which reading the payments fit (core readGross).
 */
export function ReportForm({
  date,
  emailed = null,
  lineRounding,
  replacing = null,
}: {
  date: string;
  emailed?: EmailedReport | null;
  lineRounding: number;
  /** Replacing a saved report: after the cash count it must keep the cash it was counted against, and say why. */
  replacing?: { counted: boolean; cash: number } | null;
}) {
  const { busy, problem, run } = useAct();
  const [raw, setRaw] = useState('');
  const [f, setF] = useState<Fields>(blank);
  const [ch, setCh] = useState<ChannelFields>(noChannels);
  const [meta, setMeta] = useState<{
    reportDate: string | null;
    dateRange: { from: string; to: string } | null;
    parser: string | null;
    profile: string | null;
  }>({ reportDate: null, dateRange: null, parser: null, profile: null });
  const [reason, setReason] = useState('');
  const [parsed, setParsed] = useState(0); // each reading opens the channels afresh when it found some
  const [voids, setVoids] = useState<{ item: string; amount: string }[]>([]);
  const [unplaced, setUnplaced] = useState<string[]>([]);
  const [read, setRead] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [emailId, setEmailId] = useState<number | null>(null);
  const [reading, startReading] = useTransition();
  const set = (k: keyof Fields) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  // An uploaded file is read on the server (a PDF's text layer, or the text as it is); a photo is kept as proof only.
  const upload = (picked: File) =>
    startReading(async () => {
      const kept = picked.type.startsWith('image/') ? await shrinkPhoto(picked) : picked;
      setFile(kept);
      setFileNote(null);
      setEmailId(null);
      const fd = new FormData();
      fd.set('file', kept);
      try {
        const r = await readUploadedReport(fd);
        if (!r.ok) {
          setFileNote(`${r.message} The file is kept with the report.`);
          return;
        }
        if (r.kind === 'photo') {
          setFileNote('A photo of the printout is kept with the report. Type the figures from it below.');
          return;
        }
        setRaw(r.text);
        parse(r.text);
        setFileNote(`Read from ${kept.name}. Check every figure against it.`);
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  // The report that came by email: its text is read the same way, and its file is kept with the report.
  const useEmailed = () => {
    if (!emailed) return;
    setEmailId(emailed.id);
    setFile(null);
    if (emailed.text?.trim()) {
      setRaw(emailed.text);
      parse(emailed.text);
      setFileNote(
        `Read from the emailed report${emailed.fileName ? ` (${emailed.fileName})` : ''}. Check every figure against it.`,
      );
    } else
      setFileNote(
        'The emailed report has no text to read (it may be a scan). It is kept with the report; type the figures from it.',
      );
  };
  const parse = (text = raw) => {
    const p = parsePosText(text);
    const x = p.fields;
    // The parser's transfer holds UPI too; the form shows bank transfers apart from it.
    const bank = x.transfer === null ? null : paise(x.transfer - (x.upi ?? 0));
    setF({
      gross: show(x.gross),
      discounts: show(x.discounts),
      cgst: show(x.cgst),
      sgst: show(x.sgst),
      vat: show(x.vat),
      service: show(x.service),
      covers: x.covers?.toString() ?? '',
      bills: x.bills?.toString() ?? '',
      card: show(x.card),
      cash: show(x.cash),
      upi: show(x.upi),
      transfer: bank ? show(bank) : '',
      guestCredit: show(x.guestCredit),
      swiggy: show(x.swiggy ?? null),
      zomato: show(x.zomato ?? null),
      district: show(x.district ?? null),
    });
    const c = noChannels();
    for (const k of CHANNELS) {
      const v = p.channels?.[k];
      if (v) c[k] = { sales: show(v.sales), orders: v.orders?.toString() ?? '' };
    }
    setCh(c);
    setParsed((n) => n + 1);
    setMeta({
      reportDate: p.reportDate,
      dateRange: p.dateRange,
      parser: p.parser,
      profile: p.profile === 'generic' ? null : p.profile,
    });
    setVoids(p.voids.map((v) => ({ item: v.item, amount: show(v.amount) })));
    setUnplaced(p.unplaced);
    setRead(true);
    toast.success(`Read ${p.matched.length} lines. Check every figure against the report.`);
  };
  const typed = (k: keyof Fields) => paise(kobo(f[k]) ?? 0);
  const taxes = paise(typed('cgst') + typed('sgst') + typed('vat'));
  const fit =
    kobo(f.gross) === null
      ? null
      : readGross(
          {
            gross: typed('gross'),
            discounts: typed('discounts'),
            taxesAndService: taxes,
            service: typed('service'),
            card: typed('card'),
            cash: typed('cash'),
            transfer: paise(typed('upi') + typed('transfer')),
            guestCredit: typed('guestCredit'),
            swiggy: typed('swiggy'),
            zomato: typed('zomato'),
            district: typed('district'),
          },
          { lineRounding: paise(lineRounding) },
        );
  const gross = paise(fit?.gross ?? kobo(f.gross) ?? 0);
  // What guests paid for the bills (the payments must add up to it), and net sales: the bills less taxes and service charge.
  const bills = billsTotal({ gross, discounts: typed('discounts') });
  const net = reportNetSales({
    gross,
    discounts: typed('discounts'),
    taxesAndService: taxes,
    service: typed('service'),
  });
  const split = PAYMENTS.reduce((t, k) => t + typed(k), 0);
  // The channels, if any were read or typed: they must agree with the bills and with what the platforms owe.
  const channelsGiven = CHANNELS.filter((c) => ch[c].sales.trim());
  const channelCheck = channelsGiven.length
    ? channelProblems({
        gross,
        discounts: typed('discounts'),
        bills: Number(f.bills.replace(/,/g, '')) || null,
        swiggy: typed('swiggy'),
        zomato: typed('zomato'),
        district: typed('district'),
        channels: Object.fromEntries(
          channelsGiven.map((c) => [
            c,
            {
              sales: paise(kobo(ch[c].sales) ?? 0),
              orders: ch[c].orders.trim() ? Number(ch[c].orders.replace(/,/g, '')) : null,
            },
          ]),
        ),
      })
    : [];
  const wrongDay = meta.dateRange
    ? `This report covers ${dayName(meta.dateRange.from)} to ${dayName(meta.dateRange.to)}: export the day-end report for one day.`
    : meta.reportDate && meta.reportDate !== date
      ? `This report says it is for ${dayName(meta.reportDate)}, not this day.`
      : null;
  const cashKept = !replacing?.counted || typed('cash') === replacing.cash;
  const covers = Number(f.covers.replace(/,/g, '')) || 0;
  const each = perCover(net, covers);

  return (
    <div className="space-y-5">
      {emailed && emailId === null ? (
        <div className="flex items-center gap-3 rounded-xl border border-primary/30 bg-card px-4 py-3.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-md bg-mint text-foreground">
            <Mail aria-hidden className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">The POS report came by email</span>
            <span className="block text-sm text-muted-foreground">
              At {emailed.at}
              {emailed.fileName ? `, ${emailed.fileName}` : ''}. Use it, then check every figure.
            </span>
          </span>
          <Button size="sm" onClick={useEmailed}>
            Use it
          </Button>
        </div>
      ) : null}
      <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3.5 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
        <input
          type="file"
          className="sr-only"
          aria-label="Upload the POS report"
          accept=".txt,.csv,.xlsx,.pdf,text/plain,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/*"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            if (picked) upload(picked);
          }}
        />
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
          {reading ? (
            <LoaderCircle aria-hidden className="size-5 animate-spin" />
          ) : file ? (
            <CircleCheck aria-hidden className="size-5" />
          ) : (
            <FileUp aria-hidden className="size-5" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{file ? file.name : 'Upload the POS report'}</span>
          <span className="block text-sm text-muted-foreground">
            {file
              ? 'Tap to pick another file'
              : 'The day-end summary as CSV or Excel (Petpooja and others), a PDF, or a photo of the printout'}
          </span>
        </span>
      </label>
      {fileNote ? <p className="rounded-lg bg-muted px-3 py-2 text-sm">{fileNote}</p> : null}
      {read && (meta.reportDate || meta.profile) && !wrongDay ? (
        <p className="text-sm text-muted-foreground">
          {meta.profile ? `Read as a ${meta.profile === 'petpooja' ? 'Petpooja' : meta.profile} report` : 'Read'}
          {meta.reportDate ? `, for ${dayName(meta.reportDate)}` : ''}.
        </p>
      ) : null}
      {wrongDay ? <Notice tone="stop">{wrongDay}</Notice> : null}
      <div>
        <Label htmlFor="pos-raw" className="font-semibold">
          Or paste the report’s text (optional)
        </Label>
        <Textarea
          id="pos-raw"
          rows={4}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder="Copy the report from the email and paste it here"
          className={`${area} font-mono text-sm placeholder:font-sans`}
        />
        <Button
          type="button"
          variant="secondary"
          className="mt-2 w-full"
          disabled={!raw.trim()}
          onClick={() => parse()}
        >
          <Sparkles aria-hidden />
          Read the report
        </Button>
        {read && unplaced.length ? (
          <Disclosure
            className="mt-2 rounded-lg bg-muted/70 px-3 py-1 text-sm"
            triggerClassName="font-medium text-foreground"
            label={`${unplaced.length} lines not used`}
          >
            <ul className="mt-1 mb-2 space-y-0.5 font-mono text-xs text-muted-foreground">
              {unplaced.map((u, i) => (
                <li key={i}>{u}</li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Amount id="pos-gross" label="Gross sales" value={f.gross} onChange={set('gross')} big />
        </div>
        <Amount id="pos-disc" label="Discounts" value={f.discounts} onChange={set('discounts')} />
        <Amount id="pos-service" label="Service charge" value={f.service} onChange={set('service')} />
        <Amount id="pos-cgst" label="CGST" value={f.cgst} onChange={set('cgst')} />
        <Amount id="pos-sgst" label="SGST" value={f.sgst} onChange={set('sgst')} />
        <div className="col-span-2 sm:col-span-1">
          <Amount id="pos-vat" label="VAT on liquor" value={f.vat} onChange={set('vat')} />
        </div>
        <p className="col-span-2 text-sm text-muted-foreground">
          A report with one GST line: half each to CGST and SGST, the odd paisa to CGST. IGST and a line just called
          “Tax” are never guessed.
        </p>
        <div>
          <Label htmlFor="pos-covers" className="font-semibold">
            Covers
          </Label>
          <Input
            id="pos-covers"
            inputMode="numeric"
            className="mt-2 figures"
            value={f.covers}
            onChange={(e) => set('covers')(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="pos-bills" className="font-semibold">
            Bills
          </Label>
          <Input
            id="pos-bills"
            inputMode="numeric"
            className="mt-2 figures"
            value={f.bills}
            onChange={(e) => set('bills')(e.target.value)}
          />
        </div>
      </div>
      <fieldset className="grid grid-cols-2 gap-3">
        <legend className="mb-2 font-semibold">How guests paid</legend>
        <Amount id="pos-card" label="Card" value={f.card} onChange={set('card')} />
        <Amount id="pos-cash" label="Cash" value={f.cash} onChange={set('cash')} />
        <Amount id="pos-upi" label="UPI" value={f.upi} onChange={set('upi')} />
        <Amount id="pos-transfer" label="Bank transfer" value={f.transfer} onChange={set('transfer')} />
        <Amount id="pos-credit" label="Guest credit" value={f.guestCredit} onChange={set('guestCredit')} />
      </fieldset>
      <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <legend className="mb-1 font-semibold">Owed by the platforms</legend>
        <p className="col-span-2 -mt-1 mb-1 text-sm text-muted-foreground sm:col-span-3">
          Orders the platforms took and paid for. They pay later, less their commission.
        </p>
        <Amount id="pos-swiggy" label="Swiggy" value={f.swiggy} onChange={set('swiggy')} />
        <Amount id="pos-zomato" label="Zomato" value={f.zomato} onChange={set('zomato')} />
        <Amount id="pos-district" label="District" value={f.district} onChange={set('district')} />
      </fieldset>
      <Disclosure
        key={parsed}
        className="rounded-xl bg-card px-4 py-1"
        triggerClassName="font-semibold"
        label={channelsGiven.length ? `Sales by channel (${channelsGiven.length})` : 'Sales by channel (optional)'}
        defaultOpen={channelsGiven.length > 0}
      >
        <div className="mt-1 mb-3 space-y-2">
          <p className="text-sm text-muted-foreground">
            Each channel’s bills total, taxes in it, and its orders. They must add up to the bills, and each platform’s
            to what it owes.
          </p>
          <div aria-hidden className="grid grid-cols-[1fr_7.5rem_6rem] gap-2 text-xs font-medium text-muted-foreground">
            <span />
            <span>Sales</span>
            <span>Orders</span>
          </div>
          {CHANNELS.map((c) => (
            <div key={c} className="grid grid-cols-[1fr_7.5rem_6rem] items-center gap-2">
              <span className="text-sm font-medium">{CHANNEL_NAMES[c]}</span>
              <MoneyInput
                aria-label={`${CHANNEL_NAMES[c]} sales`}
                placeholder="0"
                value={ch[c].sales}
                onChange={(e) => setCh((x) => ({ ...x, [c]: { ...x[c], sales: e.target.value } }))}
              />
              <Input
                aria-label={`${CHANNEL_NAMES[c]} orders`}
                placeholder="0"
                inputMode="numeric"
                className="figures"
                value={ch[c].orders}
                onChange={(e) => setCh((x) => ({ ...x, [c]: { ...x[c], orders: e.target.value } }))}
              />
            </div>
          ))}
          {channelsGiven.length ? (
            channelCheck.length ? (
              <Status tone="stop">{channelCheck[0]}</Status>
            ) : (
              <Status tone="ok">The channels agree with the bills</Status>
            )
          ) : null}
        </div>
      </Disclosure>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl bg-muted px-4 py-3 text-sm">
        <span>
          Net sales <Money kobo={net} className="font-semibold" />
        </span>
        {each !== null ? (
          <span>
            Per cover <Money kobo={each} className="font-semibold" />
          </span>
        ) : null}
        <span>
          Bills total <Money kobo={bills} className="font-semibold" />
        </span>
        {kobo(f.gross) === null ? null : fit ? (
          <Status tone="ok">
            Payments add up to the bills, gross read as {fit.reading === 'before_tax' ? 'before tax' : 'including tax'}
            {fit.roundOff ? `, round-off ${formatRupees(fit.roundOff)}` : ''}
          </Status>
        ) : (
          <Status tone="stop">
            Payments {formatRupees(split)}, {formatRupees(Math.abs(split - bills))} {split > bills ? 'over' : 'short'}{' '}
            of the bills
          </Status>
        )}
      </div>
      <div>
        <p className="mb-2 font-semibold">Voids on the report</p>
        <div className="space-y-2">
          {voids.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                aria-label={`Void ${i + 1} item`}
                placeholder="Item"
                className="min-w-0 flex-1"
                value={v.item}
                onChange={(e) => setVoids(voids.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))}
              />
              <Input
                aria-label={`Void ${i + 1} amount`}
                placeholder="Amount"
                inputMode="decimal"
                className="w-28 figures"
                value={v.amount}
                onChange={(e) => setVoids(voids.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove void ${i + 1}`}
                className="text-destructive"
                onClick={() => setVoids(voids.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            className="text-brand"
            onClick={() => setVoids([...voids, { item: '', amount: '' }])}
          >
            <Plus aria-hidden />
            Add a void
          </Button>
        </div>
      </div>
      {replacing ? (
        <div>
          <Label htmlFor="pos-reason" className="font-semibold">
            Why it is being replaced{replacing.counted ? '' : ' (optional)'}
          </Label>
          <Textarea
            id="pos-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={area}
            placeholder="For example: the POS sent the report before the last bills were settled"
          />
          {replacing.counted ? (
            <p className={`mt-2 text-sm ${cashKept ? 'text-muted-foreground' : 'font-medium text-destructive'}`}>
              The cash is already counted against {formatRupees(paise(replacing.cash))} of cash sales, so the new report
              must keep that cash total. The owner and the accountant are told.
            </p>
          ) : null}
        </div>
      ) : null}
      <Problem text={problem} />
      <Button
        size="lg"
        className="w-full"
        disabled={
          busy ||
          kobo(f.gross) === null ||
          !!wrongDay ||
          !cashKept ||
          (!!replacing?.counted && reason.trim().length < 5)
        }
        onClick={() =>
          run(() => {
            const fd = new FormData();
            fd.set('date', date);
            fd.set(
              'input',
              JSON.stringify({
                source: emailId ? 'email' : file ? 'upload' : read && raw.trim() ? 'paste' : 'typed',
                raw,
                ...f,
                voids,
                channels: ch,
                reportDate: read ? meta.reportDate : null,
                dateRange: read ? meta.dateRange : null,
                parser: read ? meta.parser : null,
                replaceReason: reason,
              }),
            );
            if (file) fd.set('file', file);
            if (emailId) fd.set('emailId', String(emailId));
            return saveSalesReport(fd);
          }, 'Sales report saved')
        }
      >
        {busy ? <Spinner aria-hidden /> : <FileText aria-hidden />}
        {replacing ? 'Replace the sales report' : 'Save the sales report'}
      </Button>
    </div>
  );
}

/**
 * A floor outlet's report: built from the day's paid bills, not entered. Built again when a bill was paid or reopened
 * since; the database refuses once the cash is counted.
 */
export function BuildReport({ date, again }: { date: string; again: boolean }) {
  const { busy, problem, run } = useAct();
  return (
    <div className="mt-3">
      <Button
        size="lg"
        className="w-full"
        disabled={busy}
        onClick={() =>
          run(() => buildSalesReport(date), again ? 'Report built again from the bills' : 'Report built from the bills')
        }
      >
        {busy ? <Spinner aria-hidden /> : again ? <RefreshCw aria-hidden /> : <FileText aria-hidden />}
        {again ? 'Build again' : 'Build report'}
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/**
 * A report saved before the tax split, split before the close (the database refuses the close until then). At a floor
 * outlet the split comes from the bills; at a POS outlet the GM types it from the printout, and its parts must add up to
 * the taxes and service charge the report holds.
 */
export function SplitReport({
  date,
  floor,
  taxes,
  transfer,
}: {
  date: string;
  floor: boolean;
  taxes: number;
  transfer: number;
}) {
  const { busy, problem, run } = useAct();
  const [f, setF] = useState({ cgst: '', sgst: '', vat: '', service: '', upi: '' });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const parts = (['cgst', 'sgst', 'vat', 'service'] as const).reduce((t, k) => t + (kobo(f[k]) ?? 0), 0);
  if (floor) {
    return (
      <div className="mt-3">
        <Button
          size="lg"
          className="w-full"
          disabled={busy}
          onClick={() => run(() => splitSalesReport(date, null), 'Taxes and UPI split from the bills')}
        >
          {busy ? <Spinner aria-hidden /> : <RefreshCw aria-hidden />}Split from the bills
        </Button>
        <Problem text={problem} />
      </div>
    );
  }
  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Amount id="split-cgst" label="CGST" value={f.cgst} onChange={set('cgst')} />
        <Amount id="split-sgst" label="SGST" value={f.sgst} onChange={set('sgst')} />
        <Amount id="split-vat" label="VAT on liquor" value={f.vat} onChange={set('vat')} />
        <Amount id="split-service" label="Service charge" value={f.service} onChange={set('service')} />
        {transfer > 0 ? (
          <div className="col-span-2">
            <Amount
              id="split-upi"
              label={`UPI, of the ${formatRupees(transfer)} of transfers`}
              value={f.upi}
              onChange={set('upi')}
            />
          </div>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        Together <Money kobo={parts} className="font-semibold text-foreground" /> of the report’s{' '}
        <Money kobo={taxes} className="font-semibold text-foreground" /> of taxes and service charge.
        {parts !== taxes ? ' They must be equal.' : ''}
      </p>
      <Button
        className="w-full"
        disabled={busy || parts !== taxes}
        onClick={() => run(() => splitSalesReport(date, f), 'Taxes and UPI split')}
      >
        {busy ? <Spinner aria-hidden /> : null}Save the split
      </Button>
      <Problem text={problem} />
    </div>
  );
}

export function SlipForm({ date, current }: { date: string; current: number | null }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState(current === null ? '' : show(current));
  return (
    <div>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Amount id="slip" label="Total on the card terminal slip" value={v} onChange={setV} big />
        </div>
        <Button size="lg" disabled={busy || !v.trim()} onClick={() => run(() => saveSlip(date, v), 'Slip total saved')}>
          {busy ? <Spinner aria-hidden /> : null}Save
        </Button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

export function VoidReason({ id }: { id: number }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState('');
  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <Input
          aria-label="Reason for this void"
          placeholder="Why it was voided"
          className="min-w-0 flex-1"
          value={v}
          onChange={(e) => setV(e.target.value)}
        />
        <Button disabled={busy || v.trim().length < 3} onClick={() => run(() => giveVoidReason(id, v))}>
          {busy ? <Spinner aria-hidden /> : null}Save
        </Button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

export function BankingForm({ date, amount, reference }: { date: string; amount: number; reference: string | null }) {
  const { busy, problem, run } = useAct();
  const [a, setA] = useState(amount ? show(amount) : '');
  const [r, setR] = useState(reference ?? '');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Amount id="bank-amount" label="Cash taken to the bank" value={a} onChange={setA} />
        <div>
          <Label htmlFor="bank-ref" className="font-semibold">
            Deposit slip number
          </Label>
          <Input
            id="bank-ref"
            className="mt-2"
            value={r}
            onChange={(e) => setR(e.target.value)}
            placeholder="HDFC 4411"
          />
        </div>
      </div>
      <Button
        variant="outline"
        className="w-full"
        disabled={busy}
        onClick={() =>
          run(() => saveBanking(date, a, r), a.trim() && kobo(a) ? 'Banking saved' : 'Saved: nothing banked')
        }
      >
        {busy ? <Spinner aria-hidden /> : null}
        {a.trim() && kobo(a) ? 'Save the banking' : 'Nothing banked today'}
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/** The blind count: the GM types what is in the cash counter first; what the books expect appears only after. */
export function CountForm({ date }: { date: string }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState('');
  return (
    <div>
      <p className="mb-3 flex gap-2 rounded-xl bg-brand-soft px-4 py-3 text-sm text-brand">
        <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
        Count first. What the books expect is shown only after, and the count can’t be changed.
      </p>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Amount id="count" label="Cash at the cash counter" value={v} onChange={setV} big />
        </div>
        <Button
          size="lg"
          disabled={busy || kobo(v) === null}
          onClick={() => run(() => saveCount(date, v), 'Count saved')}
        >
          {busy ? <Spinner aria-hidden /> : null}Save count
        </Button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

export function CashNoteForm({ date, owner }: { date: string; owner: boolean }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState('');
  return (
    <div className="mt-3">
      <Label htmlFor="cash-note" className="font-semibold">
        What happened to the difference?{owner ? ' The owner is asked to approve it.' : ''}
      </Label>
      <Textarea
        id="cash-note"
        rows={2}
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder="For example: ₹500 change given twice at the bar"
        className={area}
      />
      <Button
        className="mt-2 w-full"
        disabled={busy || v.trim().length < 3}
        onClick={() => run(() => saveCashNote(date, v), owner ? 'Explained. The owner has been asked.' : 'Explained')}
      >
        {busy ? <Spinner aria-hidden /> : null}Save the explanation
      </Button>
      <Problem text={problem} />
    </div>
  );
}

export function ApproveCash({ date }: { date: string }) {
  const { busy, problem, run } = useAct();
  return (
    <div className="mt-3">
      <Button
        className="w-full"
        disabled={busy}
        onClick={() => run(() => approveCashDifference(date), 'Cash difference approved')}
      >
        {busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Approve the difference
      </Button>
      <Problem text={problem} />
    </div>
  );
}

export function CloseButton({ date, ready }: { date: string; ready: boolean }) {
  const { busy, problem, run } = useAct();
  return (
    <div>
      <ConfirmButton
        size="lg"
        className="w-full"
        disabled={busy || !ready}
        onConfirm={() => run(() => closeTheDay(date), 'Day closed. The owner has tonight’s numbers.')}
        title="Close the day?"
        confirm="Close the day"
        description="Sales, banking and the cash count go into the books, and the day is sealed. The owner gets tonight’s numbers."
      >
        {busy ? <Spinner aria-hidden /> : <Lock aria-hidden />}Close the day
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}

/**
 * The tips a floor outlet owes its staff, paid from the cash counter by the GM or the owner: at most what is owed, with who was
 * paid. The form keeps one key until a payout goes through, so sending it again after a lost answer records it once.
 */
export function TipsPayout({ owed }: { owed: number }) {
  const { busy, problem, run } = useAct();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [key, setKey] = useState(newKey);
  const k = kobo(amount);
  const tooMuch = k !== null && k > owed;
  const pay = () =>
    run(async () => {
      const r = await payOutTips(amount, note, key);
      if (r.ok) {
        setKey(newKey());
        setAmount('');
        setNote('');
        setOpen(false);
      }
      return r;
    }, 'Tips paid out');
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">
            Tips owed to staff: <Money kobo={owed} />
          </h2>
          <p className="text-sm text-muted-foreground">
            {owed > 0
              ? 'Each closed day’s tips, less those paid out. Pay them from the cash counter.'
              : 'Every tip taken has been paid out.'}
          </p>
        </div>
        {owed > 0 && !open ? (
          <Button variant="outline" className="shrink-0" onClick={() => setOpen(true)}>
            <HandCoins aria-hidden />
            Pay out
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Amount id="tips-amount" label="Tips paid out" value={amount} onChange={setAmount} />
            <div>
              <Label htmlFor="tips-note" className="font-semibold">
                Who was paid
              </Label>
              <Input
                id="tips-note"
                className="mt-2"
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Kavita and Arun, the evening shift"
              />
            </div>
          </div>
          {tooMuch ? (
            <p className="text-sm font-medium text-destructive">Staff are owed only {formatRupees(owed)}.</p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={busy || k === null || k <= 0 || tooMuch || note.trim().length < 3} onClick={pay}>
              {busy ? <Spinner aria-hidden /> : <HandCoins aria-hidden />}Pay out
            </Button>
          </div>
        </div>
      ) : null}
      <Problem text={problem} />
    </div>
  );
}

export function SettlementForm({ date, card }: { date: string; card: number }) {
  const { busy, problem, run } = useAct();
  const [received, setReceived] = useState('');
  const [reference, setReference] = useState('');
  const rec = kobo(received);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Amount id={`settle-${date}`} label="Received in the bank" value={received} onChange={setReceived} />
        <div>
          <Label htmlFor={`settle-ref-${date}`} className="font-semibold">
            Settlement reference
          </Label>
          <Input
            id={`settle-ref-${date}`}
            className="mt-2"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="SET-1026"
          />
        </div>
      </div>
      {rec !== null ? (
        <p className="text-sm text-muted-foreground">
          Fees: <Money kobo={card - rec} className="font-semibold text-foreground" /> (
          {card ? (((card - rec) / card) * 100).toFixed(2) : '0'}% of card sales)
        </p>
      ) : null}
      <ConfirmButton
        className="w-full"
        disabled={busy || rec === null || rec > card || reference.trim().length < 2}
        onConfirm={() => run(() => enterSettlement(date, received, '', reference), 'Card settled')}
        title="Enter the card settlement?"
        confirm="Enter the settlement"
        description="The card sales are cleared against what reached the bank. The day becomes final once its UPI is settled too."
      >
        {busy ? <Spinner aria-hidden /> : null}Enter the settlement
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}

/**
 * A day's UPI money arriving in the bank: what arrived, and the fees are the rest. A QR that pays the bank directly has
 * no fee, so it arrives whole.
 */
export function UpiSettlementForm({ date, upi }: { date: string; upi: number }) {
  const { busy, problem, run } = useAct();
  const [received, setReceived] = useState('');
  const [reference, setReference] = useState('');
  const rec = kobo(received);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Amount id={`upi-${date}`} label="UPI received in the bank" value={received} onChange={setReceived} />
        <div>
          <Label htmlFor={`upi-ref-${date}`} className="font-semibold">
            Bank reference
          </Label>
          <Input
            id={`upi-ref-${date}`}
            className="mt-2"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="UPI-0412"
          />
        </div>
      </div>
      <Button type="button" variant="ghost" className="text-brand" onClick={() => setReceived(show(upi))}>
        It arrived whole, no fee
      </Button>
      {rec !== null ? (
        <p className="text-sm text-muted-foreground">
          Fees: <Money kobo={upi - rec} className="font-semibold text-foreground" /> (
          {upi ? (((upi - rec) / upi) * 100).toFixed(2) : '0'}% of UPI sales)
        </p>
      ) : null}
      <ConfirmButton
        className="w-full"
        disabled={busy || rec === null || rec > upi || reference.trim().length < 2}
        onConfirm={() => run(() => enterUpiSettlement(date, received, '', reference), 'UPI settled')}
        title="Enter the UPI settlement?"
        confirm="Enter the settlement"
        description="The day’s UPI sales are cleared against what reached the bank. The day becomes final once its card is settled too."
      >
        {busy ? <Spinner aria-hidden /> : null}Enter the UPI settlement
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}
