import { redirect } from 'next/navigation';
import { getViewer } from '@/server/session';
import { plainName } from '@/components/kanjo/format';
import { AuthShell } from '@/components/kanjo/auth/auth-shell';
import { ChoosePinForm } from '@/components/kanjo/auth/pin-forms';

export const metadata = { title: 'Pick your PIN' };

/** First sign-in with a temporary PIN from the owner: the person picks their own before they can do anything else. */
export default async function SetPin() {
  const v = await getViewer();
  if (!v) redirect('/login');
  if (!v.mustChangePin) redirect('/');
  return (
    <AuthShell>
      <h1 className="font-title text-2xl font-semibold text-foreground">Pick your own PIN</h1>
      <p className="mt-1.5 mb-8 text-muted-foreground">
        Welcome, {plainName(v.signedIn.display_name)}. The PIN the owner gave you works once; choose one only you know.
      </p>
      <ChoosePinForm askOld={false} />
    </AuthShell>
  );
}
