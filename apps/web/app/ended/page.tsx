import { redirect } from 'next/navigation';
import { DoorOpen, LogOut } from 'lucide-react';
import { SpotIcon } from '@/components/kanjo/spot-icon';
import { signOut } from '../actions';
import { getViewer } from '../../server/session';
import { longDate } from '@/components/kanjo/format';
import { AuthShell } from '@/components/kanjo/auth/auth-shell';
import { PendingButton } from '@/components/kanjo/pending-button';
import { OWNERS_SUPPORT, PRODUCT_NAME } from '@/lib/brand';

/** Switching a person off ends their access the same day, and a paused business shows nothing to anyone: the database shows them nothing from then on. */
export default async function Ended() {
  const v = await getViewer();
  if (!v) redirect('/login');
  if (v.outlet) redirect('/');
  const paused = v.paused;
  return (
    <AuthShell>
      <SpotIcon icon={DoorOpen} className="ml-2" />
      <h1 className="mt-7 font-title text-xl font-semibold text-foreground">
        {paused ? `${PRODUCT_NAME} access is paused` : `${v.person.display_name}, your access has ended`}
      </h1>
      <p className="mt-3 text-muted-foreground">
        {paused ? (
          `${PRODUCT_NAME} access for ${v.business?.name ?? 'this restaurant'} is paused. Ask the owner. ${OWNERS_SUPPORT}`
        ) : (
          <>
            {v.accessEnded ? `Your last day with access was ${longDate(v.accessEnded)}. ` : ''}
            {`You can no longer see or send anything in ${PRODUCT_NAME}. If this is wrong, ask the owner.`}
          </>
        )}
      </p>
      <form action={signOut} className="mt-8">
        <PendingButton size="lg" variant="outline" className="w-full">
          <LogOut aria-hidden />
          Sign out
        </PendingButton>
      </form>
    </AuthShell>
  );
}
