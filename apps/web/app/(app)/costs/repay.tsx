'use client';
import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Banknote, Landmark } from 'lucide-react';
import { toast } from 'sonner';
import { UNREACHABLE } from '@/lib/brand';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { payBack } from './actions';

/** Pay a spend back whole: from the cash counter (the GM or the owner; a cash counter that can't cover it leaves it owed), or by bank (the owner). */
export function Repay({ id, bank }: { id: number; bank: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (from: 'cash' | 'bank') =>
    start(async () => {
      try {
        const r = await payBack(id, from);
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        toast.success(from === 'cash' ? 'Paid back from the cash counter' : 'Paid back by bank');
        router.refresh();
      } catch {
        toast.error(UNREACHABLE);
      }
    });
  return (
    <div className={`mt-3 grid gap-2 ${bank ? 'grid-cols-2' : ''}`}>
      <Button variant="outline" disabled={busy} onClick={() => run('cash')}>
        {busy ? <Spinner aria-hidden /> : <Banknote aria-hidden />}Pay back from the cash counter
      </Button>
      {bank ? (
        <Button variant="outline" disabled={busy} onClick={() => run('bank')}>
          <Landmark aria-hidden />
          Pay back by bank
        </Button>
      ) : null}
    </div>
  );
}
