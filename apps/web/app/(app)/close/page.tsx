import { Fold } from '@/components/kanjo/fold';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CircleCheck, CircleDashed, Lock, ShieldCheck } from 'lucide-react';
import { cn } from 'cn';
import {
  CHANNELS,
  CHANNEL_NAMES,
  billsTotal,
  cashVerdict,
  formatRupees,
  lockTimeLabel,
  perCover,
  reportNetSales,
} from '@kanjo/core';
import { dayLock, dayStatus, personNames } from '@/server/books';
import { UnlockButton } from '../today/unlock';
import { closeDateFor, closeState, daysWithoutReport, reportSplit, tipsOwed } from '@/server/close';
import { emailedReport } from '@/server/pos-email';
import { floorOn, has, requireViewer, today } from '@/server/session';
import { clock, dayOf, longDate, plainName } from '@/components/kanjo/format';
import { Money } from '@/components/kanjo/money';
import { ListCard, PageHeader, Row } from '@/components/kanjo/primitives';
import { Notice } from '@/components/kanjo/notice';
import { dayHref } from '@/lib/links';
import { StatusBadge } from '@/components/kanjo/status';
import {
  ApproveCash,
  BankingForm,
  BuildReport,
  CashNoteForm,
  CloseButton,
  CountForm,
  ReportForm,
  SlipForm,
  SplitReport,
  TipsPayout,
  VoidReason,
} from './steps';
import { Disclosure } from '@/components/kanjo/disclosure';
import { tableName } from '@/components/kanjo/floor/lines';

function Step({
  n,
  title,
  done,
  note,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="rounded-2xl bg-card p-5">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-md text-sm font-bold',
            done ? 'bg-success-soft text-success' : 'bg-muted text-muted-foreground',
          )}
        >
          {done ? <CircleCheck aria-label="Done" className="size-5" /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{title}</h2>
          {note ? <div className="mt-0.5 text-sm text-muted-foreground">{note}</div> : null}
        </div>
      </div>
      {children ? <div className="mt-4">{children}</div> : null}
    </li>
  );
}

/** A report saved before the tax split: it is split once, here, before the close. */
function SplitNote({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 rounded-xl bg-warning-soft px-4 py-3">
      <p className="font-medium text-warning">Split the taxes and UPI before closing</p>
      <p className="mt-0.5 text-sm text-foreground">
        This report was saved before each tax went to its own account. Type its parts from the printout; nothing else on
        it changes.
      </p>
      {children}
    </div>
  );
}

/** The GM's close: every step the design asks for, in order, and the gates the database checks again at Close. */
export default async function Close({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const v = await requireViewer((v) => has(v, 'gm', 'owner', 'accountant'));
  const date = closeDateFor((await searchParams).date);
  // A floor outlet's sales come from its own paid bills: its report is built from them, never pasted, typed or emailed.
  const floor = floorOn(v);
  const can = has(v, 'gm', 'owner') && !v.readOnly;
  // The tips the outlet owes its staff, for the payout once the day is closed (managers only).
  const [s, emailed, owedTips, missing, status, lockSet] = await Promise.all([
    closeState(v.person.id, v.outlet.id, date, floor),
    floor ? null : emailedReport(v.person.id, v.outlet.id, date),
    floor && can ? tipsOwed(v.person.id, v.outlet.id) : null,
    floor ? [] : daysWithoutReport(v.person.id, v.outlet.id),
    dayStatus({ personId: v.person.id }, v.outlet.id, date),
    dayLock(v.outlet.id),
  ]);
  const t = s.tables;
  // A POS report that came by email for this day, ready to use until a report is saved.
  const fromEmail = emailed
    ? { id: emailed.id, at: clock(emailed.received_at), fileName: emailed.file_name, text: emailed.raw_text }
    : null;
  const names = await personNames([
    s.close?.closed_by ?? null,
    s.close?.counted_by ?? null,
    ...s.entries.map((e) => e.posted_by),
  ]);
  const who = (p: string | null) => (p === v.person.id ? 'you' : plainName(names.get(p ?? '') ?? 'someone'));
  const closed = !!s.close?.closed_at;
  // A locked day takes no entries, and the close posts the day's sales, so it can't close until the owner unlocks it.
  const locked = !closed && !status.acceptsEntries;
  const isOwner = has(v, 'owner') && !v.readOnly;
  const r = s.report;
  const counted = s.close?.counted_kobo !== null && s.close?.counted_kobo !== undefined;
  const verdict = s.difference === null ? null : cashVerdict(s.difference, s.policy);
  const ready = s.gates.every((g) => g.ok);
  const gate = (k: string) => s.gates.find((g) => g.key === k)!;
  // Net sales: the bills less taxes and service charge (the same figure Today, Insights and the books give). The bills
  // total is what guests paid for them, which the payments must add up to.
  const net = r
    ? reportNetSales({
        gross: r.gross_kobo,
        discounts: r.discounts_kobo,
        taxesAndService: r.taxes_kobo,
        service: r.service_charge_kobo,
      })
    : 0;
  const bills = r ? billsTotal({ gross: r.gross_kobo, discounts: r.discounts_kobo }) : 0;
  const each = r ? perCover(net, r.covers) : null;
  const unsplit = !!r && !reportSplit(r);
  const upi = r?.upi_kobo ?? 0;
  // The gross the report printed: saved in the including-tax form, with any round-off in it.
  const printedGross = r ? r.gross_kobo - r.round_off_kobo - (r.gross_read === 'before_tax' ? r.taxes_kobo : 0) : 0;
  const editable = can && !closed;
  const voids = s.voids.filter((x) => x.kind !== 'cancel');
  const cancels = s.voids.filter((x) => x.kind === 'cancel');

  return (
    <div className="max-w-2xl">
      <PageHeader
        title={closed ? 'Day closed' : 'Close the day'}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span>
              {longDate(date)}
              {date === today() ? ' (today)' : ''} at {v.outlet.name}.
            </span>
            {closed ? (
              <StatusBadge tone="ok" icon={Lock}>
                Closed by {who(s.close!.closed_by)}, {clock(s.close!.closed_at!)}
              </StatusBadge>
            ) : (
              <StatusBadge tone="wait">
                {s.gates.filter((g) => g.ok).length} of {s.gates.length} checks pass
              </StatusBadge>
            )}
          </span>
        }
      />

      {closed ? (
        <ListCard className="mb-5 px-4">
          <Row
            label={
              <Link href={dayHref(date)} className="hover:underline">
                Net sales
              </Link>
            }
            note={
              each !== null
                ? `${r!.covers} covers, ${formatRupees(each)} each. Before taxes and service charge`
                : 'Before taxes and service charge'
            }
          >
            <Money kobo={net} />
          </Row>
          {r?.service_charge_kobo ? (
            <Row label="Service charge">
              <Money kobo={r.service_charge_kobo} />
            </Row>
          ) : null}
          {r ? (
            <Row label="Bills total" note="What guests paid, taxes in it">
              <Money kobo={bills} />
            </Row>
          ) : null}
          <Row label="Cash count" note={s.close!.cash_note ?? undefined}>
            {s.difference === 0 ? (
              'Exact'
            ) : (
              <>
                <Money kobo={Math.abs(s.difference ?? 0)} /> {(s.difference ?? 0) < 0 ? 'short' : 'over'}
              </>
            )}
          </Row>
          <Row
            label="Card"
            note={
              s.close!.settled_at
                ? `Settled ${dayOf(new Date(s.close!.settled_at))}`
                : 'Waiting for the card settlement'
            }
          >
            <Money kobo={r?.card_kobo ?? 0} />
          </Row>
          {upi ? (
            <Row
              label="UPI"
              note={
                s.close!.upi_settled_at
                  ? `Settled ${dayOf(new Date(s.close!.upi_settled_at))}`
                  : 'Waiting for the UPI settlement'
              }
            >
              <Money kobo={upi} />
            </Row>
          ) : null}
          {r?.tips_kobo ? (
            <Row label="Tips" note="Paid on top of the bills, owed to staff">
              <Money kobo={r.tips_kobo} />
            </Row>
          ) : null}
          <Row
            label="Clean day"
            note={
              s.close!.clean
                ? 'Every check matched'
                : `Closed with a cash difference over ${formatRupees(s.policy.cashTolerance)}`
            }
          >
            {s.close!.clean ? 'Yes' : 'No'}
          </Row>
          <Row label="Seal" note="Every entry up to the close, sealed">
            <span className="font-mono text-sm">{s.close!.seal?.slice(0, 16)}</span>
          </Row>
        </ListCard>
      ) : null}
      {closed && t && owedTips !== null ? (
        <div className="mb-5 rounded-2xl bg-card p-5">
          <TipsPayout owed={owedTips} />
        </div>
      ) : null}

      {missing.filter((d) => d !== date).length ? (
        <Notice
          tone="wait"
          className="mb-5"
          title={
            missing.filter((d) => d !== date).length === 1
              ? 'A day has no sales report'
              : `${missing.filter((d) => d !== date).length} days have no sales report`
          }
        >
          <p>
            Every day needs its report, a quiet day included (all figures 0).{' '}
            {missing
              .filter((d) => d !== date)
              .slice(0, 7)
              .map((d, i) => (
                <span key={d}>
                  {i ? ', ' : ''}
                  <Link href={`/close?date=${d}`} className="font-semibold text-brand">
                    {longDate(d)}
                  </Link>
                </span>
              ))}
            {missing.filter((d) => d !== date).length > 7 ? ' and more' : ''}.
          </p>
        </Notice>
      ) : null}

      <ol className="space-y-3">
        {t ? (
          <Step
            n={1}
            title="Sales from the bills"
            done={!!r && !s.stale}
            note={
              r && !s.stale ? (
                <>
                  Built from {r.bills ?? 0} paid {r.bills === 1 ? 'bill' : 'bills'}, {clock(r.created_at)}: net sales{' '}
                  <Money kobo={net} />, bills total <Money kobo={bills} />
                  {r.covers ? `, ${r.covers} covers` : ''}.
                </>
              ) : r ? (
                'A bill was paid or reopened after the report was built. Build it again.'
              ) : (
                'The day’s paid bills, added up. Build the report from them once every table has paid.'
              )
            }
          >
            <ListCard className="px-4">
              <Row label="Bills paid" note={t.covers ? `${t.covers} covers` : undefined}>
                {t.bills}
              </Row>
              <Row label="Dishes">
                <Money kobo={t.dishes} />
              </Row>
              {t.service ? (
                <Row label="Service charge">
                  <Money kobo={t.service} />
                </Row>
              ) : null}
              <Row
                label="GST"
                note={
                  <>
                    CGST <Money kobo={t.cgst} />, SGST <Money kobo={t.sgst} />
                  </>
                }
              >
                <Money kobo={t.taxes} />
              </Row>
              <Row label="Gross" note="Dishes, service charge and GST">
                <Money kobo={t.gross} />
              </Row>
              {t.discounts ? (
                <Row label="Discounts">
                  <Money kobo={t.discounts} />
                </Row>
              ) : null}
              <Row label="Tips" note="Paid on top of the bills, owed to staff once the day closes">
                <Money kobo={t.tips} />
              </Row>
              {(
                [
                  ['Card', t.card],
                  ['Cash', t.cash],
                  ['UPI', t.upi],
                ] as const
              ).map(([l, k]) => (
                <Row key={l} label={l} note={t.tips ? 'Tips included' : undefined}>
                  <Money kobo={k} />
                </Row>
              ))}
              <Row
                label="Tables still open"
                note={
                  t.open_tables
                    ? `${t.open_labels.map(tableName).join(', ')}. The count waits until every table has paid.`
                    : undefined
                }
              >
                {t.open_tables ? <StatusBadge tone="wait">{t.open_tables}</StatusBadge> : 'None'}
              </Row>
              {r && !s.stale ? (
                <Row label={gate('split').label}>
                  {gate('split').ok ? (
                    <StatusBadge tone="ok">Yes</StatusBadge>
                  ) : (
                    <StatusBadge tone="stop">No</StatusBadge>
                  )}
                </Row>
              ) : null}
            </ListCard>
            {editable && !counted && (!r || s.stale) ? <BuildReport date={date} again={!!r} /> : null}
            {editable && unsplit && !s.stale ? (
              <SplitNote>
                <SplitReport
                  date={date}
                  floor
                  taxes={r!.taxes_kobo + r!.service_charge_kobo}
                  transfer={r!.transfer_kobo}
                />
              </SplitNote>
            ) : null}
          </Step>
        ) : (
          <Step
            n={1}
            title="Sales report"
            done={!!r}
            note={
              r ? (
                <>
                  Net sales <Money kobo={net} />, bills total <Money kobo={bills} />
                  {r.covers ? `, ${r.covers} covers` : ''}.{' '}
                  {r.source === 'upload'
                    ? 'From the uploaded file.'
                    : r.source === 'email'
                      ? 'From the emailed report.'
                      : r.source === 'paste'
                        ? 'Pasted, then read by the app.'
                        : 'Typed from the report.'}
                  {r.file_path ? (
                    <>
                      {' '}
                      <a
                        href={`/pos-file/${r.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-brand"
                      >
                        See the file
                      </a>
                    </>
                  ) : null}
                </>
              ) : (
                'From the POS day-end report. Paste it, or type the figures.'
              )
            }
          >
            {r ? (
              <ListCard className="px-4">
                {r.gross_read ? (
                  <Row
                    label={r.gross_read === 'before_tax' ? 'Gross read as before tax' : 'Gross read as including tax'}
                    note={
                      r.gross_read === 'before_tax' ? (
                        <>
                          <Money kobo={printedGross} /> printed, plus{' '}
                          <Money kobo={r.taxes_kobo + r.service_charge_kobo} /> of taxes and service charge
                        </>
                      ) : (
                        'Taxes and service charge are inside it'
                      )
                    }
                  >
                    <Money kobo={r.gross_kobo - r.round_off_kobo} />
                  </Row>
                ) : null}
                {r.round_off_kobo ? (
                  <Row label="Round-off" note="What guests paid beyond the report’s figures; it goes into sales">
                    <Money kobo={r.round_off_kobo} />
                  </Row>
                ) : null}
                {r.service_charge_kobo ? (
                  <Row label="Service charge">
                    <Money kobo={r.service_charge_kobo} />
                  </Row>
                ) : null}
                {unsplit ? (
                  <Row label="Taxes and service charge" note="Saved before taxes were split">
                    <Money kobo={r.taxes_kobo} />
                  </Row>
                ) : (
                  (
                    [
                      ['CGST', r.cgst_kobo],
                      ['SGST', r.sgst_kobo],
                      ['VAT', r.vat_kobo],
                    ] as const
                  )
                    .filter(([l, k]) => k || l !== 'VAT')
                    .map(([l, k]) => (
                      <Row key={l} label={l}>
                        <Money kobo={k ?? 0} />
                      </Row>
                    ))
                )}
                {(
                  [
                    ['Card', r.card_kobo],
                    ['Cash', r.cash_kobo],
                    ...(unsplit
                      ? [['Transfer', r.transfer_kobo]]
                      : [
                          ['UPI', upi],
                          ['Bank transfer', r.transfer_kobo - upi],
                        ]),
                    ['Guest credit', r.guest_credit_kobo],
                  ] as [string, number][]
                ).map(([l, k]) => (
                  <Row key={l} label={l}>
                    <Money kobo={k} />
                  </Row>
                ))}
                {(
                  [
                    ['Swiggy', r.swiggy_kobo],
                    ['Zomato', r.zomato_kobo],
                    ['District', r.district_kobo],
                  ] as [string, number][]
                )
                  .filter(([, k]) => k > 0)
                  .map(([l, k]) => (
                    <Row key={l} label={`Owed by ${l}`} note="Paid later, less its commission">
                      <Money kobo={k} />
                    </Row>
                  ))}
                {r.channels
                  ? CHANNELS.filter((c) => r.channels![c]).map((c) => (
                      <Row
                        key={c}
                        label={CHANNEL_NAMES[c]}
                        note={r.channels![c]!.orders !== null ? `${r.channels![c]!.orders} orders` : 'Sales by channel'}
                      >
                        <Money kobo={r.channels![c]!.sales} />
                      </Row>
                    ))
                  : null}
                {r.channels ? (
                  <Row label={gate('channels').label} note={gate('channels').detail}>
                    {gate('channels').ok ? (
                      <StatusBadge tone="ok">Yes</StatusBadge>
                    ) : (
                      <StatusBadge tone="stop">No</StatusBadge>
                    )}
                  </Row>
                ) : null}
                <Row label="Payments add up to the bills">
                  {gate('split').ok ? (
                    <StatusBadge tone="ok">Yes</StatusBadge>
                  ) : (
                    <StatusBadge tone="stop">No</StatusBadge>
                  )}
                </Row>
              </ListCard>
            ) : editable ? (
              <ReportForm date={date} emailed={fromEmail} lineRounding={s.policy.lineRounding} />
            ) : null}
            {editable && unsplit ? (
              <SplitNote>
                <SplitReport
                  date={date}
                  floor={false}
                  taxes={r!.taxes_kobo + r!.service_charge_kobo}
                  transfer={r!.transfer_kobo}
                />
              </SplitNote>
            ) : null}
            {r?.replaces ? (
              <p className="mt-2 text-sm text-muted-foreground">
                Replaces an earlier report{r.replace_reason ? `: ${r.replace_reason}` : ''}. The earlier one is kept.
              </p>
            ) : null}
            {r && editable ? (
              <Disclosure className="mt-3" label="Replace the report">
                <div className="mt-3">
                  <ReportForm
                    date={date}
                    lineRounding={s.policy.lineRounding}
                    replacing={{ counted, cash: r.cash_kobo }}
                  />
                </div>
              </Disclosure>
            ) : null}
          </Step>
        )}

        <Step
          n={2}
          title="Card slip"
          done={gate('slip').ok}
          note={
            s.close?.slip_total_kobo !== null && s.close?.slip_total_kobo !== undefined ? (
              <>
                Slip <Money kobo={s.close.slip_total_kobo} />
                {r ? (
                  <>
                    , {t ? 'card on the bills' : 'POS card'} <Money kobo={r.card_kobo} />
                    {t && r.tips_kobo ? ' with its tips' : ''}.{' '}
                    {gate('slip').ok ? 'They match.' : 'They must match to the rupee.'}
                  </>
                ) : null}
              </>
            ) : t ? (
              'The total on the card terminal’s end-of-day slip. It must equal the card paid on the bills, tips included.'
            ) : (
              'The total on the card terminal’s end-of-day slip. It must equal the POS card total.'
            )
          }
        >
          {editable && !gate('slip').ok ? <SlipForm date={date} current={s.close?.slip_total_kobo ?? null} /> : null}
        </Step>

        <Step
          n={3}
          title="Voids"
          done={!!r && gate('voids').ok}
          note={
            voids.length
              ? t
                ? 'A dish voided at a table is approved there by the GM or the owner, with its reason.'
                : 'Every void needs a reason.'
              : t
                ? 'No dish voided at a table this day.'
                : !r
                  ? 'From the report.'
                  : 'No voids on the report.'
          }
        >
          {voids.length || cancels.length ? (
            <ul className="space-y-3">
              {voids.map((x) => (
                <li key={`${x.kind}:${x.ref}`} className="rounded-lg bg-muted/60 px-3 py-2.5">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">{x.item}</span>
                    <Money kobo={x.amount_kobo} />
                  </div>
                  {x.kind === 'floor' ? (
                    <p className="text-sm text-muted-foreground">
                      {x.reason}.{' '}
                      {x.status === 'requested' ? (
                        <span className="font-medium text-warning">Waiting for the GM</span>
                      ) : (
                        'Approved at the table'
                      )}
                    </p>
                  ) : x.reason ? (
                    <p className="text-sm text-muted-foreground">{x.reason}</p>
                  ) : editable ? (
                    <VoidReason id={x.ref} />
                  ) : (
                    <p className="text-sm text-warning">No reason yet</p>
                  )}
                </li>
              ))}
              {cancels.length ? (
                <li className="px-1 text-sm text-muted-foreground">
                  {cancels.length === 1 ? 'One dish' : `${cancels.length} dishes`} cancelled before cooking, not voids:{' '}
                  {cancels.map((c) => c.item).join(', ')}.
                </li>
              ) : null}
            </ul>
          ) : null}
        </Step>

        <Step
          n={4}
          title="Cash banked today"
          done={counted}
          note={
            s.close?.banked_kobo ? (
              <>
                Banked <Money kobo={s.close.banked_kobo} />
                {s.close.bank_reference ? `, slip ${s.close.bank_reference}` : ''}.
              </>
            ) : (
              'Cash taken from the cash counter to the bank, if any. Before the count.'
            )
          }
        >
          {editable && !counted ? (
            <BankingForm date={date} amount={s.close?.banked_kobo ?? 0} reference={s.close?.bank_reference ?? null} />
          ) : null}
        </Step>

        <Step
          n={5}
          title="Count the cash"
          done={gate('cash').ok}
          note={
            counted ? (
              <>
                Counted <Money kobo={s.close!.counted_kobo!} /> by {who(s.close!.counted_by)}. The books expect{' '}
                <Money kobo={s.close!.expected_kobo ?? 0} />.
              </>
            ) : t ? (
              'A blind count of the cash counter, cash tips in it. Once counted, the night is cut off: a table opened after it belongs to the next day.'
            ) : (
              'A blind count of the cash counter.'
            )
          }
        >
          {!counted ? (
            editable ? (
              !r ? (
                <p className="text-sm text-muted-foreground">
                  {t ? 'Build the report from the bills first.' : 'Enter the sales report first.'}
                </p>
              ) : t && t.open_tables ? (
                <p className="text-sm text-muted-foreground">
                  {t.open_tables === 1 ? 'A table is' : `${t.open_tables} tables are`} still open. Count once every
                  table has paid.
                </p>
              ) : s.stale ? (
                <p className="text-sm text-muted-foreground">
                  A bill was paid after the report was built. Build the report again first.
                </p>
              ) : (
                <CountForm date={date} />
              )
            ) : null
          ) : (
            <>
              <p
                className={cn(
                  'rounded-xl px-4 py-3 font-semibold',
                  verdict === 'ok'
                    ? 'bg-success-soft text-success'
                    : verdict === 'explain'
                      ? 'bg-warning-soft text-warning'
                      : 'bg-danger-soft text-destructive',
                )}
              >
                {s.difference === 0 ? (
                  'Exact.'
                ) : (
                  <>
                    <Money kobo={Math.abs(s.difference!)} /> {s.difference! < 0 ? 'short' : 'over'}.{' '}
                  </>
                )}
                {verdict === 'ok'
                  ? s.difference
                    ? ` Inside ${formatRupees(s.policy.cashTolerance)}: it posts to cash over and short.`
                    : ''
                  : verdict === 'explain'
                    ? ' The GM explains it.'
                    : ` Over ${formatRupees(s.policy.cashGmLimit)}: the owner approves it.`}
              </p>
              {s.close!.cash_note ? <p className="mt-2 text-sm">“{s.close!.cash_note}”</p> : null}
              {verdict !== 'ok' && !s.close!.cash_note && editable ? (
                <CashNoteForm date={date} owner={verdict === 'owner'} />
              ) : null}
              {verdict === 'owner' && s.close!.cash_note && !s.close!.cash_approved_by ? (
                has(v, 'owner') && !v.readOnly && !closed ? (
                  <ApproveCash date={date} />
                ) : (
                  <p className="mt-2 text-sm text-warning">Waiting for the owner to approve.</p>
                )
              ) : null}
              {s.close!.cash_approved_by ? <p className="mt-2 text-sm text-success">Approved by the owner.</p> : null}
            </>
          )}
        </Step>

        <Step
          n={6}
          title="Deliveries"
          done={gate('deliveries').ok}
          note={
            s.deliveries.length
              ? `${s.deliveries.filter((d) => d.status !== 'expected').length} of ${s.deliveries.length} received or marked.`
              : 'None expected.'
          }
        >
          {s.deliveries.some((d) => d.status === 'expected') ? (
            <ul className="space-y-1.5 text-sm">
              {s.deliveries
                .filter((d) => d.status === 'expected')
                .map((d) => (
                  <li key={d.order_id} className="flex items-center justify-between gap-2">
                    <span>{d.supplierName}</span>
                    {can ? (
                      <Link
                        href="/receive"
                        className="inline-flex min-h-9 items-center font-semibold text-brand pointer-coarse:min-h-11"
                      >
                        Receive or mark
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">Expected</span>
                    )}
                  </li>
                ))}
            </ul>
          ) : null}
        </Step>

        <Step
          n={7}
          title="Bills waiting"
          done={gate('exceptions').ok}
          note={
            s.waiting ? (
              <>
                {s.waiting} from this day still waiting.{' '}
                <Link href="/exceptions" className="font-semibold text-brand">
                  Clear them
                </Link>
                .
              </>
            ) : (
              'Nothing from this day is waiting.'
            )
          }
        />

        <Step
          n={8}
          title="Staff entries"
          done={closed || !s.entries.some((e) => !e.entry_confirmations)}
          note={
            s.entries.length
              ? closed
                ? 'Checked by the GM at close.'
                : 'Look them over. Closing confirms them, with your name on each.'
              : 'No bills posted by staff this day.'
          }
        >
          {s.entries.length ? (
            <ul className="divide-y rounded-lg border text-sm">
              <Fold show={6} noun={['bill', 'bills']} className="px-3">
                {s.entries.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{e.memo.replace('Purchase bill, ', '')}</span>
                      <span className="text-muted-foreground">
                        {who(e.posted_by)}, {clock(e.posted_at)}
                      </span>
                    </span>
                    <Money
                      kobo={e.journal_lines.reduce((t, l) => t + l.debit_kobo, 0)}
                      className="shrink-0 font-semibold"
                    />
                  </li>
                ))}
              </Fold>
            </ul>
          ) : null}
        </Step>
      </ol>

      {!closed ? (
        <div className="mt-6 space-y-3">
          {!ready ? (
            <ul className="space-y-1.5 rounded-2xl bg-card p-5 text-sm">
              {s.gates.map((g) => (
                <li key={g.key} className="flex items-start gap-2">
                  {g.ok ? (
                    <CircleCheck aria-label="Passes" className="mt-0.5 size-4 shrink-0 text-success" />
                  ) : (
                    <CircleDashed aria-label="Not yet" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className={g.ok ? 'text-muted-foreground' : 'font-medium'}>
                    {g.label}
                    {!g.ok && g.detail && !/^\d/.test(g.detail) ? `: ${g.detail.toLowerCase()}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-2 rounded-xl bg-success-soft px-4 py-3 font-medium text-success">
              <ShieldCheck aria-hidden className="size-5" />
              Every check passes. Closing posts the sales, the banking and any cash difference, and seals the day.
            </p>
          )}
          {locked ? (
            <div className="rounded-xl bg-muted px-4 py-3 text-sm">
              <p className="flex items-center gap-2 font-semibold">
                <Lock aria-hidden className="size-4 shrink-0" />
                This day is locked
              </p>
              <p className="mt-1 text-muted-foreground">
                {isOwner
                  ? 'Unlock it to post the close. It locks again by itself.'
                  : 'Only the owner can unlock it to close.'}
              </p>
              {isOwner ? (
                <div className="mt-3">
                  <UnlockButton
                    date={date}
                    label={longDate(date)}
                    relock={lockTimeLabel(lockSet.time)}
                    cta="Unlock to close"
                    primary
                    className="w-full"
                  />
                </div>
              ) : null}
            </div>
          ) : can ? (
            <CloseButton date={date} ready={ready} />
          ) : (
            <p className="text-center text-sm text-muted-foreground">Only the GM or the owner closes the day.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
