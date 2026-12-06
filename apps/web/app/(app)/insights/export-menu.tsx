'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import { PRODUCT_SLUG, UNREACHABLE } from '@/lib/brand';
import { Spinner } from '@/components/ui/spinner';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Choice, ChoiceItem } from '@/components/ki/choice';
import {
  ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogTrigger,
} from '@/components/ki/responsive-dialog';

const REPORTS = [
  { value: 'summary', label: 'Summary', note: 'Sales, costs, profit and cash flow for the period, with the charts in the PDF.' },
  { value: 'transactions', label: 'Every transaction', note: 'Each journal line: day, type, who posted it, account, debit and credit.' },
  { value: 'suppliers', label: 'Suppliers', note: 'What each supplier is owed, the open bills and when they are due, and what was paid.' },
  { value: 'trial', label: 'Trial balance', note: 'Every account’s balance at the end of the period.' },
] as const;

/** The owner's data out of the app: a report, a format, a period. The file is built fresh and downloads straight away. */
export function ExportMenu({ from, to, max }: { from: string; to: string; max: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string>('summary');
  const [format, setFormat] = useState<string>('xlsx');
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const ok = !!a && !!b && a <= b;
  const href = `/insights/export?report=${report}&format=${format}&from=${a}&to=${b}`;
  // Built on the server and handed over when ready; the panel shows it's working, since a long PDF takes a moment.
  const download = async () => {
    setBusy(true);
    try {
      const res = await fetch(href);
      if (!res.ok) { toast.error(res.status === 403 ? 'Only the owner can export.' : (await res.text()) || 'The file couldn’t be made. Try again.'); return; }
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `${PRODUCT_SLUG}-export.${format}`;
      const url = URL.createObjectURL(await res.blob());
      const link = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`Exported ${name}`);
      setOpen(false);
    } catch { toast.error(UNREACHABLE); }
    finally { setBusy(false); }
  };
  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => { if (busy) return; setOpen(o); if (o) { setA(from); setB(to); } }}>
      <ResponsiveDialogTrigger asChild>
        <Button variant="outline"><Download aria-hidden />Export</Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Export</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>Built from the books as they stand now. Excel keeps every figure as a number you can add up.</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-5">
            <fieldset>
              <legend className="mb-2 font-semibold">What</legend>
              <Choice aria-label="Report" value={report} onValueChange={setReport} className="grid grid-cols-2">
                {REPORTS.map((r) => <ChoiceItem key={r.value} value={r.value} className="h-11 text-sm">{r.label}</ChoiceItem>)}
              </Choice>
              <p className="mt-2 text-sm text-muted-foreground">{REPORTS.find((r) => r.value === report)?.note}{report === 'transactions' && format === 'pdf' ? ' A long period takes a little while as a PDF; Excel is quicker.' : ''}</p>
            </fieldset>
            <fieldset>
              <legend className="mb-2 font-semibold">As</legend>
              <Choice aria-label="Format" value={format} onValueChange={setFormat}>
                <ChoiceItem value="xlsx"><FileSpreadsheet aria-hidden />Excel</ChoiceItem>
                <ChoiceItem value="pdf"><FileText aria-hidden />PDF</ChoiceItem>
              </Choice>
            </fieldset>
            <fieldset className="grid grid-cols-2 gap-3">
              <legend className="mb-2 font-semibold">{report === 'trial' ? 'Balances at the end of' : 'Period'}</legend>
              <div><Label htmlFor="exp-from" className="text-sm text-muted-foreground">From</Label><Input id="exp-from" type="date" max={max} className="mt-1.5" value={a} onChange={(e) => setA(e.target.value)} /></div>
              <div><Label htmlFor="exp-to" className="text-sm text-muted-foreground">To</Label><Input id="exp-to" type="date" max={max} className="mt-1.5" value={b} onChange={(e) => setB(e.target.value)} /></div>
            </fieldset>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            {ok ? (
              <Button size="lg" disabled={busy} onClick={download}>{busy ? <><Spinner aria-hidden />Making the file</> : <><Download aria-hidden />Download {format === 'pdf' ? 'PDF' : 'Excel file'}</>}</Button>
            ) : <Button size="lg" disabled>Pick a start before the end</Button>}
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
