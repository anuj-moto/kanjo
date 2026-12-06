'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, FileText, FileUp, HandCoins, Lock, LoaderCircle, Mail, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatRupees, kobo as paise, moneyParts, parsePosText, readGross } from '@ki/core';
import { UNREACHABLE } from '@/lib/brand';
import { kobo } from '@/components/ki/bill/lines';
import { Money } from '@/components/ki/money';
import { MoneyInput } from '@/components/ki/money-input';
import { Status } from '@/components/ki/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ActResult } from '@/server/close';
import {
  approveCashDifference, buildSalesReport, closeTheDay, enterSettlement, giveVoidReason, payOutTips, readUploadedReport, saveBanking, saveCashNote, saveCount,
  saveSalesReport, saveSlip,
} from './actions';
import { newKey, shrinkPhoto } from '../receive/_flow/photo';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmButton } from '@/components/ki/confirm-button';
import { Disclosure } from '@/components/ki/disclosure';

const area = 'mt-2';

function useAct() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (work: () => Promise<ActResult | { ok: boolean; message?: string }>, success?: string) => start(async () => {
    setProblem(null);
    try {
      const r = await work();
      if (!r.ok) { setProblem((r as { message: string }).message); return; }
      if (success) toast.success(success);
      router.refresh();
    } catch { toast.error(UNREACHABLE); }
  });
  return { busy, problem, run };
}
const Problem = ({ text }: { text: string | null }) => (text ? <p role="alert" className="mt-2 text-sm font-medium text-destructive">{text}</p> : null);

function Amount({ id, label, value, onChange, big }: { id: string; label: string; value: string; onChange: (v: string) => void; big?: boolean }) {
  return (
    <div>
      <Label htmlFor={id} className="font-semibold">{label}</Label>
      <MoneyInput id={id} placeholder="0" value={value} onChange={(e) => onChange(e.target.value)} className="mt-2" size={big ? 'lg' : 'default'} />
    </div>
  );
}

type Fields = { gross: string; discounts: string; taxes: string; covers: string; bills: string; card: string; cash: string; transfer: string; guestCredit: string };
const blank: Fields = { gross: '', discounts: '', taxes: '', covers: '', bills: '', card: '', cash: '', transfer: '', guestCredit: '' };
const show = (k: number | null) => (k === null ? '' : (({ sign, whole, fraction }) => `${sign}${whole}${fraction ? `.${fraction}` : ''}`)(moneyParts(k)));

export interface EmailedReport { id: number; at: string; fileName: string | null; text: string | null }

/**
 * The POS day-end report: by email, uploaded or pasted (code reads it; the GM checks every figure), or typed from the
 * printout. Gross may be printed with or before tax; the summary says which reading the payments fit (core readGross).
 */
export function ReportForm({ date, emailed = null, lineRounding }: { date: string; emailed?: EmailedReport | null; lineRounding: number }) {
  const { busy, problem, run } = useAct();
  const [raw, setRaw] = useState('');
  const [f, setF] = useState<Fields>(blank);
  const [voids, setVoids] = useState<{ item: string; amount: string }[]>([]);
  const [unplaced, setUnplaced] = useState<string[]>([]);
  const [read, setRead] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [emailId, setEmailId] = useState<number | null>(null);
  const [reading, startReading] = useTransition();
  const set = (k: keyof Fields) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  // An uploaded file is read on the server (a PDF's text layer, or the text as it is); a photo is kept as proof only.
  const upload = (picked: File) => startReading(async () => {
    const kept = picked.type.startsWith('image/') ? await shrinkPhoto(picked) : picked;
    setFile(kept); setFileNote(null); setEmailId(null);
    const fd = new FormData();
    fd.set('file', kept);
    try {
      const r = await readUploadedReport(fd);
      if (!r.ok) { setFileNote(`${r.message} The file is kept with the report.`); return; }
      if (r.kind === 'photo') { setFileNote('A photo of the printout is kept with the report. Type the figures from it below.'); return; }
      setRaw(r.text); parse(r.text); setFileNote(`Read from ${kept.name}. Check every figure against it.`);
    } catch { toast.error(UNREACHABLE); }
  });
  // The report that came by email: its text is read the same way, and its file is kept with the report.
  const useEmailed = () => {
    if (!emailed) return;
    setEmailId(emailed.id); setFile(null);
    if (emailed.text?.trim()) {
      setRaw(emailed.text); parse(emailed.text);
      setFileNote(`Read from the emailed report${emailed.fileName ? ` (${emailed.fileName})` : ''}. Check every figure against it.`);
    } else setFileNote('The emailed report has no text to read (it may be a scan). It is kept with the report; type the figures from it.');
  };
  const parse = (text = raw) => {
    const p = parsePosText(text);
    setF({ gross: show(p.fields.gross), discounts: show(p.fields.discounts), taxes: show(p.fields.taxesAndService), covers: p.fields.covers?.toString() ?? '',
      bills: p.fields.bills?.toString() ?? '', card: show(p.fields.card), cash: show(p.fields.cash), transfer: show(p.fields.transfer), guestCredit: show(p.fields.guestCredit) });
    setVoids(p.voids.map((v) => ({ item: v.item, amount: show(v.amount) })));
    setUnplaced(p.unplaced); setRead(true);
    toast.success(`Read ${p.matched.length} lines. Check every figure against the report.`);
  };
  const typed = (k: keyof Fields) => paise(kobo(f[k]) ?? 0);
  const fit = kobo(f.gross) === null ? null : readGross({ gross: typed('gross'), discounts: typed('discounts'), taxesAndService: typed('taxes'),
    card: typed('card'), cash: typed('cash'), transfer: typed('transfer'), guestCredit: typed('guestCredit') }, { lineRounding: paise(lineRounding) });
  const net = (fit?.gross ?? kobo(f.gross) ?? 0) - (kobo(f.discounts) ?? 0);
  const split = ['card', 'cash', 'transfer', 'guestCredit'].reduce((t, k) => t + (kobo(f[k as keyof Fields]) ?? 0), 0);
  const covers = Number(f.covers.replace(/,/g, '')) || 0;

  return (
    <div className="space-y-5">
      {emailed && emailId === null ? (
        <div className="flex items-center gap-3 rounded-xl border border-primary/30 bg-card px-4 py-3.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-mint text-foreground"><Mail aria-hidden className="size-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">The POS report came by email</span>
            <span className="block text-sm text-muted-foreground">At {emailed.at}{emailed.fileName ? `, ${emailed.fileName}` : ''}. Use it, then check every figure.</span>
          </span>
          <Button size="sm" onClick={useEmailed}>Use it</Button>
        </div>
      ) : null}
      <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-3.5 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
        <input type="file" className="sr-only" aria-label="Upload the POS report" accept=".txt,.csv,.pdf,text/plain,text/csv,application/pdf,image/*"
          onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) upload(picked); }} />
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-foreground">
          {reading ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : file ? <CircleCheck aria-hidden className="size-5" /> : <FileUp aria-hidden className="size-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{file ? file.name : 'Upload the POS report'}</span>
          <span className="block text-sm text-muted-foreground">{file ? 'Tap to pick another file' : 'The email’s text or CSV, a PDF, or a photo of the printout'}</span>
        </span>
      </label>
      {fileNote ? <p className="rounded-lg bg-muted px-3 py-2 text-sm">{fileNote}</p> : null}
      <div>
        <Label htmlFor="pos-raw" className="font-semibold">Or paste the report’s text (optional)</Label>
        <Textarea id="pos-raw" rows={4} value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="Copy the report from the email and paste it here" className={`${area} font-mono text-sm`} />
        <Button type="button" variant="secondary" className="mt-2 w-full" disabled={!raw.trim()} onClick={() => parse()}><Sparkles aria-hidden />Read the report</Button>
        {read && unplaced.length ? (
          <Disclosure className="mt-2 rounded-lg bg-muted/70 px-3 py-1 text-sm" triggerClassName="font-medium text-foreground" label={`${unplaced.length} lines not used`}>
            <ul className="mt-1 mb-2 space-y-0.5 font-mono text-xs text-muted-foreground">{unplaced.map((u, i) => <li key={i}>{u}</li>)}</ul></Disclosure>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2"><Amount id="pos-gross" label="Gross sales" value={f.gross} onChange={set('gross')} big /></div>
        <Amount id="pos-disc" label="Discounts" value={f.discounts} onChange={set('discounts')} />
        <Amount id="pos-tax" label="GST and service charge" value={f.taxes} onChange={set('taxes')} />
        <div><Label htmlFor="pos-covers" className="font-semibold">Covers</Label><Input id="pos-covers" inputMode="numeric" className="figures mt-2" value={f.covers} onChange={(e) => set('covers')(e.target.value)} /></div>
        <div><Label htmlFor="pos-bills" className="font-semibold">Bills</Label><Input id="pos-bills" inputMode="numeric" className="figures mt-2" value={f.bills} onChange={(e) => set('bills')(e.target.value)} /></div>
      </div>
      <fieldset className="grid grid-cols-2 gap-3">
        <legend className="mb-2 font-semibold">How guests paid</legend>
        <Amount id="pos-card" label="Card" value={f.card} onChange={set('card')} />
        <Amount id="pos-cash" label="Cash" value={f.cash} onChange={set('cash')} />
        <Amount id="pos-transfer" label="Transfer" value={f.transfer} onChange={set('transfer')} />
        <Amount id="pos-credit" label="Guest credit" value={f.guestCredit} onChange={set('guestCredit')} />
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl bg-muted px-4 py-3 text-sm">
        <span>Net sales <Money kobo={net} className="font-semibold" /></span>
        {covers ? <span>Per cover <Money kobo={Math.round(net / covers / 100) * 100} className="font-semibold" /></span> : null}
        {kobo(f.gross) === null ? null : fit
          ? <Status tone="ok">Payments add up, gross read as {fit.reading === 'before_tax' ? 'before tax' : 'including tax'}{fit.roundOff ? `, round-off ${formatRupees(fit.roundOff)}` : ''}</Status>
          : <Status tone="stop">Payments {formatRupees(split)}, {formatRupees(Math.abs(split - net))} {split > net ? 'over' : 'short'}</Status>}
      </div>
      <div>
        <p className="mb-2 font-semibold">Voids on the report</p>
        <div className="space-y-2">
          {voids.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input aria-label={`Void ${i + 1} item`} placeholder="Item" className="min-w-0 flex-1" value={v.item} onChange={(e) => setVoids(voids.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))} />
              <Input aria-label={`Void ${i + 1} amount`} placeholder="Amount" inputMode="decimal" className="figures w-28" value={v.amount} onChange={(e) => setVoids(voids.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove void ${i + 1}`} className="text-destructive" onClick={() => setVoids(voids.filter((_, j) => j !== i))}><Trash2 aria-hidden /></Button>
            </div>
          ))}
          <Button type="button" variant="ghost" className="text-brand" onClick={() => setVoids([...voids, { item: '', amount: '' }])}><Plus aria-hidden />Add a void</Button>
        </div>
      </div>
      <Problem text={problem} />
      <Button size="lg" className="w-full" disabled={busy || kobo(f.gross) === null}
        onClick={() => run(() => {
          const fd = new FormData();
          fd.set('date', date);
          fd.set('input', JSON.stringify({ source: emailId ? 'email' : file ? 'upload' : read && raw.trim() ? 'paste' : 'typed', raw, ...f, voids }));
          if (file) fd.set('file', file);
          if (emailId) fd.set('emailId', String(emailId));
          return saveSalesReport(fd);
        }, 'Sales report saved')}>
        {busy ? <Spinner aria-hidden /> : <FileText aria-hidden />}Save the sales report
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
      <Button size="lg" className="w-full" disabled={busy}
        onClick={() => run(() => buildSalesReport(date), again ? 'Report built again from the bills' : 'Report built from the bills')}>
        {busy ? <Spinner aria-hidden /> : again ? <RefreshCw aria-hidden /> : <FileText aria-hidden />}{again ? 'Build again' : 'Build report'}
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
        <div className="flex-1"><Amount id="slip" label="Total on the card terminal slip" value={v} onChange={setV} big /></div>
        <Button size="lg" disabled={busy || !v.trim()} onClick={() => run(() => saveSlip(date, v), 'Slip total saved')}>{busy ? <Spinner aria-hidden /> : null}Save</Button>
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
        <Input aria-label="Reason for this void" placeholder="Why it was voided" className="min-w-0 flex-1" value={v} onChange={(e) => setV(e.target.value)} />
        <Button disabled={busy || v.trim().length < 3} onClick={() => run(() => giveVoidReason(id, v))}>{busy ? <Spinner aria-hidden /> : null}Save</Button>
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
        <div><Label htmlFor="bank-ref" className="font-semibold">Deposit slip number</Label><Input id="bank-ref" className="mt-2" value={r} onChange={(e) => setR(e.target.value)} placeholder="HDFC 4411" /></div>
      </div>
      <Button variant="outline" className="w-full bg-card" disabled={busy} onClick={() => run(() => saveBanking(date, a, r), a.trim() && kobo(a) ? 'Banking saved' : 'Saved: nothing banked')}>
        {busy ? <Spinner aria-hidden /> : null}{a.trim() && kobo(a) ? 'Save the banking' : 'Nothing banked today'}
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/** The blind count: the GM types what is in the till first; what the books expect appears only after. */
export function CountForm({ date }: { date: string }) {
  const { busy, problem, run } = useAct();
  const [v, setV] = useState('');
  return (
    <div>
      <p className="mb-3 flex gap-2 rounded-xl bg-brand-soft px-4 py-3 text-sm text-brand"><Lock aria-hidden className="mt-0.5 size-4 shrink-0" />Count first. What the books expect is shown only after, and the count can’t be changed.</p>
      <div className="flex items-end gap-2">
        <div className="flex-1"><Amount id="count" label="Cash in the till" value={v} onChange={setV} big /></div>
        <Button size="lg" disabled={busy || kobo(v) === null} onClick={() => run(() => saveCount(date, v), 'Count saved')}>{busy ? <Spinner aria-hidden /> : null}Save count</Button>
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
      <Label htmlFor="cash-note" className="font-semibold">What happened to the difference?{owner ? ' The owner is asked to approve it.' : ''}</Label>
      <Textarea id="cash-note" rows={2} value={v} onChange={(e) => setV(e.target.value)} placeholder="For example: ₹500 change given twice at the bar" className={area} />
      <Button className="mt-2 w-full" disabled={busy || v.trim().length < 3} onClick={() => run(() => saveCashNote(date, v), owner ? 'Explained. The owner has been asked.' : 'Explained')}>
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
      <Button className="w-full" disabled={busy} onClick={() => run(() => approveCashDifference(date), 'Cash difference approved')}>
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
      <ConfirmButton size="lg" className="w-full" disabled={busy || !ready} onConfirm={() => run(() => closeTheDay(date), 'Day closed. The owner has tonight’s numbers.')}
        title="Close the day?" confirm="Close the day"
        description="Sales, banking and the cash count go into the books, and the day is sealed. The owner gets tonight’s numbers.">
        {busy ? <Spinner aria-hidden /> : <Lock aria-hidden />}Close the day
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}

/**
 * The tips a floor outlet owes its staff, paid from the till by the GM or the owner: at most what is owed, with who was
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
  const pay = () => run(async () => {
    const r = await payOutTips(amount, note, key);
    if (r.ok) { setKey(newKey()); setAmount(''); setNote(''); setOpen(false); }
    return r;
  }, 'Tips paid out');
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">Tips owed to staff: <Money kobo={owed} /></h2>
          <p className="text-sm text-muted-foreground">{owed > 0 ? 'Each closed day’s tips, less those paid out. Pay them from the till.' : 'Every tip taken has been paid out.'}</p>
        </div>
        {owed > 0 && !open ? <Button variant="outline" className="shrink-0 bg-card" onClick={() => setOpen(true)}><HandCoins aria-hidden />Pay out</Button> : null}
      </div>
      {open ? (
        <div className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Amount id="tips-amount" label="Tips paid out" value={amount} onChange={setAmount} />
            <div>
              <Label htmlFor="tips-note" className="font-semibold">Who was paid</Label>
              <Input id="tips-note" className="mt-2" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Kavita and Arun, the evening shift" />
            </div>
          </div>
          {tooMuch ? <p className="text-sm font-medium text-destructive">Staff are owed only {formatRupees(owed)}.</p> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="bg-card" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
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
        <div><Label htmlFor={`settle-ref-${date}`} className="font-semibold">Settlement reference</Label><Input id={`settle-ref-${date}`} className="mt-2" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="SET-1026" /></div>
      </div>
      {rec !== null ? <p className="text-sm text-muted-foreground">Fees: <Money kobo={card - rec} className="font-semibold text-foreground" /> ({card ? ((card - rec) / card * 100).toFixed(2) : '0'}% of card sales)</p> : null}
      <ConfirmButton className="w-full" disabled={busy || rec === null || rec > card || reference.trim().length < 2} onConfirm={() => run(() => enterSettlement(date, received, '', reference), 'Settled. The day is final.')}
        title="Enter the settlement?" confirm="Enter the settlement"
        description="The card sales are cleared against what reached the bank, and the day becomes final.">
        {busy ? <Spinner aria-hidden /> : null}Enter the settlement
      </ConfirmButton>
      <Problem text={problem} />
    </div>
  );
}
