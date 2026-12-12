import { redirect } from 'next/navigation';
import { PRODUCT_NAME } from '@/lib/brand';
import { AuthShell } from '@/components/kanjo/auth/auth-shell';
import { SignInForm } from '@/components/kanjo/auth/pin-forms';
import { currentPlatformAdmin } from '@/server/platform/session';
import { platformSignIn } from '../actions';

export const metadata = { title: 'Platform sign-in' };

/** The console's own sign-in: phone number and PIN, no account type, no welcome slides. Signed in already: the console. */
export default async function PlatformLogin() {
  if (await currentPlatformAdmin()) redirect('/platform');
  return (
    <AuthShell headline={`${PRODUCT_NAME} platform`} note="Where restaurant businesses are set up and kept running.">
      <h1 className="font-title text-2xl font-semibold text-foreground">Platform sign-in</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        For the {PRODUCT_NAME} team. Sign in with your phone number and 6-digit PIN.
      </p>
      <SignInForm
        action={platformSignIn}
        accountTypes={null}
        rememberKey="kanjo-platform-phone"
        help={`Forgot your PIN? A platform admin’s PIN is reset by the team that runs ${PRODUCT_NAME}, in the database (the README says how).`}
      />
    </AuthShell>
  );
}
