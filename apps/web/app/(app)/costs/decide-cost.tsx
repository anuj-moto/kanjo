'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, X } from 'lucide-react';
import { toast } from 'sonner';
import { COST_HEADS } from '@ki/core';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { judgeCost } from './actions';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TillNote } from '@/components/ki/till-note';

/** The owner approves a cost (changing its kind if needed) or rejects it with a reason. */
export function DecideCost({ id, head }: { id: number; head: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [h, setH] = useState(head);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const run = (approve: boolean) => start(async () => {
    setProblem(null);
    try {
      const r = await judgeCost(id, approve, note, h);
      if (!r.ok) { if (approve && r.till) { setTill(r.message); setNote(''); } else setProblem(r.message); return; }
      toast.success(approve ? 'Approved and posted' : 'Rejected'); router.refresh();
    } catch { toast.error(UNREACHABLE); }
  });
  return (
    <div className="mt-3 space-y-2">
      <Select value={h} onValueChange={setH}>
        <SelectTrigger aria-label="Kind of cost" className="w-full"><SelectValue placeholder="Kind of cost" /></SelectTrigger>
        <SelectContent>{COST_HEADS.map((x) => <SelectItem key={x.code} value={x.code}>{x.name}</SelectItem>)}</SelectContent>
      </Select>
      {rejecting ? (
        <div className="flex gap-2">
          <Input aria-label="Why it’s rejected" placeholder="Why it’s rejected" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button variant="destructive" disabled={busy || !note.trim()} onClick={() => run(false)}>{busy ? <Spinner aria-hidden /> : null}Reject</Button>
        </div>
      ) : (
        <>
        {till ? <TillNote message={till} value={note} onChange={setNote} /> : null}
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy || (!!till && !note.trim())} onClick={() => run(true)}>{busy ? <Spinner aria-hidden /> : <CircleCheck aria-hidden />}Approve</Button>
          <Button variant="outline" className="bg-card text-destructive hover:bg-danger-soft" disabled={busy} onClick={() => { setRejecting(true); setTill(null); setNote(''); }}><X aria-hidden />Reject</Button>
        </div>
        </>
      )}
      {problem ? <p role="alert" className="text-sm font-medium text-destructive">{problem}</p> : null}
    </div>
  );
}
