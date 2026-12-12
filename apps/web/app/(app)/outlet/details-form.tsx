'use client';
import { useActionState, useEffect } from 'react';
import { Save } from 'lucide-react';
import { toast } from 'sonner';
import { saveOutletAction } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Notice } from '@/components/kanjo/notice';
import { OutletFields, type OutletValues } from '@/components/kanjo/outlet-fields';

/** The owner's form for the outlet on screen: every detail at once, saved together. */
export function OutletDetailsForm({ initial }: { initial: OutletValues }) {
  const [state, action, busy] = useActionState(saveOutletAction, null);
  useEffect(() => {
    if (state?.ok) toast.success('Outlet details saved');
  }, [state]);
  return (
    <form action={action} className="space-y-5">
      <OutletFields initial={initial} moreOpen />
      {state && !state.ok ? <Notice tone="stop">{state.message}</Notice> : null}
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy}>
        {busy ? <Spinner aria-hidden /> : <Save aria-hidden />}Save details
      </Button>
    </form>
  );
}
