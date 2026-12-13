'use client';
import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CircleAlert, FileUp, LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { type Platform, PLATFORM_NAMES, formatRupees, kobo as paise, moneyParts } from '@kanjo/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/kanjo/bill/lines';
import { Choice, ChoiceItem } from '@/components/kanjo/choice';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { longDate } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { MoneyInput } from '@/components/kanjo/money-input';
import { Status } from '@/components/kanjo/status';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import type { MoneyInCandidate, PayoutPreview, SettlementPreview } from '@/server/money-in';
import {
  matchIncoming,
  readPayoutFile,
  readSettlementFile,
  recordPlatformPayout,
  recordSettlements,
  recordTypedSettlement,
  savePlatformTerms,
} from './actions';
import { DateField } from '@/components/kanjo/date-field';

// Money coming in: card and UPI settlements (from the acquirer's or gateway's file, or typed), the platforms' payouts
// (from their annexure, checked order by order), the platforms' terms, and the bank lines they arrive as.

type Result = { ok: true; note?: string } | { ok: false; message: string };
function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (work: () => Promise<Result>, success: string, after?: () => void) =>
    start(async () => {
      setProblem(null);
      try {
        const r = await work();
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        toast.success(r.note ?? success);
        after?.();
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return { busy, problem, run, setProblem };
}
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="mt-2 text-sm font-medium text-destructive">
      {text}
    </p>
  ) : null;
const show = (k: number) =>
  (({ sign, whole, fraction }) => `${sign}${whole}${fraction ? `.${fraction}` : ''}`)(moneyParts(paise(k)));
const pct = (bp: number | null) => (bp === null ? '–' : `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`);

function FilePick({
  label,
  hint,
  busy,
  onPick,
}: {
  label: string;
  hint: string;
  busy: boolean;
  onPick: (f: File) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3.5 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
      <input
        type="file"
        className="sr-only"
        aria-label={label}
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onPick(f);
        }}
      />
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
        {busy ? (
          <LoaderCircle aria-hidden className="size-5 animate-spin" />
        ) : (
          <FileUp aria-hidden className="size-5" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{label}</span>
        <span className="block text-sm text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}
const Issues = ({ items, tone = 'stop' }: { items: string[]; tone?: 'stop' | 'wait' }) =>
  items.length ? (
    <ul className={`mt-2 space-y-1 text-sm ${tone === 'stop' ? 'text-destructive' : 'text-warning'}`}>
      {items.map((t, i) => (
        <li key={i} className="flex gap-1.5">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t}
        </li>
      ))}
    </ul>
  ) : null;
const Line = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3 text-sm">
    <span className="text-muted-foreground">{label}</span>
    <span className="font-medium">{children}</span>
  </div>
);

// ---------------------------------------------------------------- settlements

/**
 * The acquirer's or gateway's settlement file: read into settlements (one per UTR or settlement id), each shown with the
 * days it clears, its fees and the GST on them, then recorded together. A file that doesn't say card or UPI takes the
 * choice made here.
 */
export function SettlementImport() {
  const { busy, problem, run, setProblem } = useAct();
  const [reading, startReading] = useTransition();
  const [channel, setChannel] = useState<'card' | 'upi' | 'file'>('card');
  const [rows, setRows] = useState<SettlementPreview[] | null>(null);
  const [unread, setUnread] = useState<string[]>([]);
  const read = (f: File) =>
    startReading(async () => {
      setProblem(null);
      setRows(null);
      const fd = new FormData();
      fd.set('file', f);
      fd.set('channel', channel === 'file' ? '' : channel);
      try {
        const r = await readSettlementFile(fd);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        setRows(r.batches);
        setUnread(r.unread);
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  const good = (rows ?? []).filter((b) => !b.problems.length && b.channel);
  return (
    <div className="space-y-3">
      <div>
        <p id="settle-channel" className="mb-2 font-semibold">
          The file is for
        </p>
        <Choice
          aria-labelledby="settle-channel"
          value={channel}
          onValueChange={(v) => setChannel(v as typeof channel)}
          className="grid grid-cols-3"
        >
          <ChoiceItem value="card" className="h-11 text-sm">
            Card
          </ChoiceItem>
          <ChoiceItem value="upi" className="h-11 text-sm">
            UPI
          </ChoiceItem>
          <ChoiceItem value="file" className="h-11 text-sm">
            It says
          </ChoiceItem>
        </Choice>
      </div>
      <FilePick
        label="Upload the settlement file"
        hint="CSV or Excel from the card acquirer or payment gateway"
        busy={reading}
        onPick={read}
      />
      {rows ? (
        <ul className="space-y-2.5">
          {rows.map((b) => (
            <li key={`${b.reference}:${b.channel}`} className="rounded-xl bg-card p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold">
                  {b.channel === 'upi' ? 'UPI' : b.channel === 'card' ? 'Card' : 'Card or UPI?'} {b.reference}
                </span>
                <span className="text-sm text-muted-foreground">{b.paidOn ? `Paid ${longDate(b.paidOn)}` : null}</span>
              </div>
              <div className="mt-2 space-y-1">
                <Line label="Sales it clears">
                  <Money kobo={b.gross} />
                </Line>
                <Line label="Fee">
                  <Money kobo={b.fee} />
                </Line>
                <Line label="GST on the fee (input credit)">
                  <Money kobo={b.feeGst} />
                </Line>
                <Line label="Reached the bank">
                  <Money kobo={b.net} />
                </Line>
              </div>
              {b.days.length ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  {b.allocated ? 'No sale dates in the file: oldest days first. ' : ''}
                  {b.days.map((d, i) => (
                    <span key={d.date}>
                      {i ? ', ' : ''}
                      {longDate(d.date)} <Money kobo={d.amount} />
                    </span>
                  ))}
                </p>
              ) : null}
              <Issues items={b.problems} />
            </li>
          ))}
        </ul>
      ) : null}
      {unread.length ? (
        <p className="text-sm text-muted-foreground">
          {unread.length} {unread.length === 1 ? 'row' : 'rows'} couldn’t be read and were left out. First: “{unread[0]}
          ”
        </p>
      ) : null}
      {rows && good.length ? (
        <ConfirmButton
          className="w-full"
          disabled={busy}
          title={`Record ${good.length} ${good.length === 1 ? 'settlement' : 'settlements'}?`}
          confirm="Record them"
          description="Each clears its days’ card or UPI sales against what reached the bank, its fee and the GST on the fee. A day cleared in full is settled."
          onConfirm={() =>
            run(
              () =>
                recordSettlements(
                  good.map((b) => ({
                    channel: b.channel!,
                    paidOn: b.paidOn!,
                    reference: b.reference,
                    gross: b.gross,
                    fee: b.fee,
                    feeGst: b.feeGst,
                    days: b.days,
                    source: 'file' as const,
                  })),
                ),
              'Settlements recorded',
              () => setRows(null),
            )
          }
        >
          {busy ? <Spinner aria-hidden /> : null}Record {good.length} {good.length === 1 ? 'settlement' : 'settlements'}
        </ConfirmButton>
      ) : null}
      <Problem text={problem} />
    </div>
  );
}

/**
 * A settlement typed by hand, for one day or several, or part of one: the days it clears (each up to what is still
 * waiting), what reached the bank, the fee and the GST on the fee.
 */
export function SettlementByHand({
  days,
  today,
}: {
  days: { date: string; card: number; upi: number }[];
  today: string;
}) {
  const { busy, problem, run } = useAct();
  const [channel, setChannel] = useState<'card' | 'upi'>('card');
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState('');
  const [received, setReceived] = useState('');
  const [fee, setFee] = useState('');
  const [feeGst, setFeeGst] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const open = days.filter((d) => (channel === 'card' ? d.card : d.upi) > 0);
  const chosen = open.filter((d) => picked[d.date] !== undefined);
  const total = chosen.reduce((t, d) => t + (kobo(picked[d.date]!) ?? 0), 0);
  const parts = (kobo(received) ?? 0) + (kobo(fee) ?? 0) + (kobo(feeGst) ?? 0);
  // The rest, once what arrived is typed, as a fee and 18% GST on it.
  const restAsFee = () => {
    const rest = total - (kobo(received) ?? 0);
    if (rest < 0) return;
    const f = Math.round(rest / 1.18);
    setFee(show(f));
    setFeeGst(show(rest - f));
  };
  return (
    <div className="space-y-3">
      <Choice
        aria-label="Card or UPI"
        value={channel}
        onValueChange={(v) => {
          setChannel(v as 'card' | 'upi');
          setPicked({});
        }}
        className="grid grid-cols-2"
      >
        <ChoiceItem value="card" className="h-11 text-sm">
          Card
        </ChoiceItem>
        <ChoiceItem value="upi" className="h-11 text-sm">
          UPI
        </ChoiceItem>
      </Choice>
      {open.length ? (
        <fieldset className="space-y-2">
          <legend className="mb-1 font-semibold">Days it clears</legend>
          {open.map((d) => {
            const waiting = channel === 'card' ? d.card : d.upi;
            const on = picked[d.date] !== undefined;
            return (
              <div key={d.date} className="grid grid-cols-[auto_1fr_8rem] items-center gap-3">
                <Checkbox
                  id={`pick-${d.date}`}
                  checked={on}
                  onCheckedChange={(c) =>
                    setPicked((x) => {
                      const y = { ...x };
                      if (c) y[d.date] = show(waiting);
                      else delete y[d.date];
                      return y;
                    })
                  }
                />
                <Label htmlFor={`pick-${d.date}`} className="text-sm">
                  {longDate(d.date)}{' '}
                  <span className="text-muted-foreground">
                    waiting <Money kobo={waiting} />
                  </span>
                </Label>
                <MoneyInput
                  aria-label={`Amount cleared for ${longDate(d.date)}`}
                  disabled={!on}
                  value={picked[d.date] ?? ''}
                  onChange={(e) => setPicked((x) => ({ ...x, [d.date]: e.target.value }))}
                />
              </div>
            );
          })}
        </fieldset>
      ) : (
        <p className="text-sm text-muted-foreground">
          No closed day has {channel === 'card' ? 'card' : 'UPI'} sales waiting.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="sh-paid" className="font-semibold">
            Arrived on
          </Label>
          <DateField id="sh-paid" max={today} className="mt-2" value={paidOn} onChange={setPaidOn} />
        </div>
        <div>
          <Label htmlFor="sh-ref" className="font-semibold">
            UTR or reference
          </Label>
          <Input
            id="sh-ref"
            className="mt-2"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="AXISN0012345"
          />
        </div>
        <div className="col-span-2">
          <Label htmlFor="sh-rec" className="font-semibold">
            Reached the bank
          </Label>
          <MoneyInput
            id="sh-rec"
            className="mt-2"
            value={received}
            onChange={(e) => setReceived(e.target.value)}
            placeholder="0"
          />
        </div>
        <div>
          <Label htmlFor="sh-fee" className="font-semibold">
            Fee
          </Label>
          <MoneyInput
            id="sh-fee"
            className="mt-2"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            placeholder="0"
          />
        </div>
        <div>
          <Label htmlFor="sh-gst" className="font-semibold">
            GST on the fee
          </Label>
          <MoneyInput
            id="sh-gst"
            className="mt-2"
            value={feeGst}
            onChange={(e) => setFeeGst(e.target.value)}
            placeholder="0"
          />
        </div>
      </div>
      {received.trim() && total > (kobo(received) ?? 0) ? (
        <Button type="button" variant="ghost" className="text-brand" onClick={restAsFee}>
          The rest is the fee, with 18% GST on it
        </Button>
      ) : null}
      <p className="text-sm text-muted-foreground">
        Days picked <Money kobo={total} className="font-semibold text-foreground" />; received, fee and GST{' '}
        <Money kobo={parts} className="font-semibold text-foreground" />.
        {total && parts !== total ? ' They must be equal.' : ''}
      </p>
      <ConfirmButton
        className="w-full"
        disabled={busy || !chosen.length || parts !== total || reference.trim().length < 2}
        title="Record the settlement?"
        confirm="Record it"
        description="The days’ sales are cleared against what reached the bank, the fee and its GST. A day cleared in full is settled."
        onConfirm={() =>
          run(
            () =>
              recordTypedSettlement({
                channel,
                paidOn,
                reference,
                received,
                fee,
                feeGst,
                days: chosen.map((d) => ({ date: d.date, amount: picked[d.date]! })),
              }),
            'Settlement recorded',
            () => {
              setPicked({});
              setReceived('');
              setFee('');
              setFeeGst('');
              setReference('');
            },
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : null}Record the settlement
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}

// ---------------------------------------------------------------- platform payouts

/**
 * A platform's payout annexure: read into its payout (one per UTR), checked order by order against the day reports and
 * earlier payouts, and the commission against the agreed rate. Findings are shown, not fixed: a day paid beyond what
 * was sold, an order paid before, a commission off the rate. An order paid before is refused when recording.
 */
export function PayoutImport({ platforms }: { platforms: Platform[] }) {
  const { busy, problem, run, setProblem } = useAct();
  const [reading, startReading] = useTransition();
  const [platform, setPlatform] = useState<Platform>(platforms[0] ?? 'swiggy');
  const [rows, setRows] = useState<PayoutPreview[] | null>(null);
  const [utr, setUtr] = useState<Record<number, string>>({});
  const read = (f: File) =>
    startReading(async () => {
      setProblem(null);
      setRows(null);
      const fd = new FormData();
      fd.set('file', f);
      fd.set('platform', platform);
      try {
        const r = await readPayoutFile(fd);
        if (!r.ok) {
          setProblem(r.message);
          return;
        }
        setRows(r.payouts);
        setUtr({});
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className="space-y-3">
      <Choice
        aria-label="Platform"
        value={platform}
        onValueChange={(v) => {
          setPlatform(v as Platform);
          setRows(null);
        }}
        className="grid grid-cols-3"
      >
        {(['swiggy', 'zomato', 'district'] as const).map((p) => (
          <ChoiceItem key={p} value={p} className="h-11 text-sm">
            {PLATFORM_NAMES[p]}
          </ChoiceItem>
        ))}
      </Choice>
      <FilePick
        label={`Upload the ${PLATFORM_NAMES[platform]} payout file`}
        hint="The order-level annexure, as CSV or Excel"
        busy={reading}
        onPick={read}
      />
      {rows?.map((p, i) => {
        const ref = p.utr ?? utr[i] ?? '';
        const blocked = p.problems.length > 0 || p.recorded || ref.trim().length < 2;
        return (
          <div key={i} className="rounded-xl bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">
                {PLATFORM_NAMES[platform]} payout {p.utr ?? ''}
              </span>
              <span className="text-sm text-muted-foreground">
                {p.paidOn ? `Paid ${longDate(p.paidOn)}` : null}
                {p.periodFrom ? `, orders ${longDate(p.periodFrom)} to ${longDate(p.periodTo!)}` : ''}
              </span>
            </div>
            {!p.utr ? (
              <div className="mt-2">
                <Label htmlFor={`utr-${i}`} className="font-semibold">
                  UTR (the file doesn’t give it)
                </Label>
                <Input
                  id={`utr-${i}`}
                  className="mt-2"
                  value={utr[i] ?? ''}
                  onChange={(e) => setUtr((x) => ({ ...x, [i]: e.target.value }))}
                  placeholder="From the bank statement"
                />
              </div>
            ) : null}
            <div className="mt-2 space-y-1">
              <Line label={`${p.lines.length} orders`}>
                <Money kobo={p.orders} />
              </Line>
              <Line
                label={
                  <>
                    Commission, {pct(p.checks.commissionBp)} {p.agreedBp !== null ? `(agreed ${pct(p.agreedBp)})` : ''}
                  </>
                }
              >
                <Money kobo={p.commission} />
              </Line>
              <Line label="GST on the commission (input credit)">
                <Money kobo={p.commissionGst} />
              </Line>
              <Line label="TDS">
                <Money kobo={p.tds} />
              </Line>
              <Line label="TCS">
                <Money kobo={p.tcs} />
              </Line>
              <Line label="GST the platform paid on the orders, section 9(5)">
                <Money kobo={p.gstPaid} />
              </Line>
              <Line label={p.adjustments < 0 ? 'Other additions' : 'Other deductions and refunds'}>
                <Money kobo={Math.abs(p.adjustments)} />
              </Line>
              <Line label="Reached the bank">
                <Money kobo={p.net} className="font-semibold" />
              </Line>
            </div>
            {p.checks.days.length ? (
              <table className="mt-3 w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="font-medium">Order day</th>
                    <th className="text-right font-medium">Sold</th>
                    <th className="text-right font-medium">Paid before</th>
                    <th className="text-right font-medium">This payout</th>
                    <th className="text-right font-medium">Still owed</th>
                  </tr>
                </thead>
                <tbody>
                  {p.checks.days.map((d) => (
                    <tr key={d.date} className={d.left < 0 ? 'text-destructive' : undefined}>
                      <td>{longDate(d.date)}</td>
                      <td className="text-right">
                        <Money kobo={d.sold} />
                      </td>
                      <td className="text-right">
                        <Money kobo={d.paidBefore} />
                      </td>
                      <td className="text-right">
                        <Money kobo={d.inPayout} />
                      </td>
                      <td className="text-right">
                        <Money kobo={d.left} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <Issues items={p.problems} />
            <Issues tone="wait" items={p.checks.findings.map((f) => f.text)} />
            {p.recorded ? (
              <Status tone="ok">Already recorded</Status>
            ) : (
              <ConfirmButton
                className="mt-3 w-full"
                disabled={busy || blocked}
                title="Record the payout?"
                confirm="Record it"
                description={`${formatRupees(p.orders)} of orders clear from ${PLATFORM_NAMES[platform]}'s receivable; commission, its GST, TDS, TCS, the 9(5) GST and other deductions go to their accounts, and ${formatRupees(p.net)} to the bank.`}
                onConfirm={() =>
                  run(
                    () =>
                      recordPlatformPayout(platform, {
                        utr: ref,
                        paidOn: p.paidOn!,
                        periodFrom: p.periodFrom,
                        periodTo: p.periodTo,
                        orders: p.orders,
                        commission: p.commission,
                        commissionGst: p.commissionGst,
                        tds: p.tds,
                        tcs: p.tcs,
                        gstPaid: p.gstPaid,
                        adjustments: p.adjustments,
                        net: p.net,
                        lines: p.lines.map((l) => ({
                          ref: l.ref,
                          date: l.date,
                          value: l.value,
                          commission: l.commission,
                          net: l.net,
                        })),
                      }),
                    'Payout recorded',
                    () => setRows((x) => x?.map((y, j) => (j === i ? { ...y, recorded: true } : y)) ?? null),
                  )
                }
              >
                {busy ? <Spinner aria-hidden /> : null}Record the payout
              </ConfirmButton>
            )}
          </div>
        );
      })}
      <Problem text={problem} />
    </div>
  );
}

/** What a platform charges, from a day: the payout check flags a commission more than one point off it. */
export function TermsForm({ today }: { today: string }) {
  const { busy, problem, run } = useAct();
  const [platform, setPlatform] = useState<Platform>('swiggy');
  const [percent, setPercent] = useState('');
  const [from, setFrom] = useState(today);
  const [note, setNote] = useState('');
  return (
    <div className="space-y-3">
      <Choice
        aria-label="Platform"
        value={platform}
        onValueChange={(v) => setPlatform(v as Platform)}
        className="grid grid-cols-3"
      >
        {(['swiggy', 'zomato', 'district'] as const).map((p) => (
          <ChoiceItem key={p} value={p} className="h-11 text-sm">
            {PLATFORM_NAMES[p]}
          </ChoiceItem>
        ))}
      </Choice>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="terms-pct" className="font-semibold">
            Commission, % of the order
          </Label>
          <Input
            id="terms-pct"
            inputMode="decimal"
            className="mt-2 figures"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            placeholder="22.5"
          />
        </div>
        <div>
          <Label htmlFor="terms-from" className="font-semibold">
            From
          </Label>
          <DateField id="terms-from" className="mt-2" value={from} onChange={setFrom} />
        </div>
      </div>
      <Input
        aria-label="Note"
        placeholder="Note, like the contract’s date (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button
        className="w-full"
        disabled={busy || !percent.trim()}
        onClick={() =>
          run(
            () => savePlatformTerms(platform, percent, from, note),
            'Terms saved',
            () => {
              setPercent('');
              setNote('');
            },
          )
        }
      >
        {busy ? <Spinner aria-hidden /> : null}Save the terms
      </Button>
      <Problem text={problem} />
    </div>
  );
}

// ---------------------------------------------------------------- the bank statement

/** A money-in line on the statement: matched to the settlement or payout of the same amount. */
export function MoneyInMatch({
  lineId,
  amount,
  candidates,
}: {
  lineId: number;
  amount: number;
  candidates: MoneyInCandidate[];
}) {
  const { busy, problem, run } = useAct();
  const fits = candidates.filter((c) => c.net === amount);
  if (!fits.length) return null;
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-2">
        {fits.map((c) => (
          <Button
            key={`${c.kind}:${c.id}`}
            size="sm"
            disabled={busy}
            onClick={() => run(() => matchIncoming(lineId, c.kind, c.id), 'Matched: the money arrived')}
          >
            {busy ? <Spinner aria-hidden /> : null}Match: {c.label}
          </Button>
        ))}
      </div>
      <Problem text={problem} />
    </div>
  );
}
