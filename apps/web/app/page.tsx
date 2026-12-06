import { redirect } from 'next/navigation';
import { ACCOUNT_HOME } from '../lib/account-types';
import { chosenAccountType, getViewer, has } from '../server/session';

/** Everyone lands on the screen their day starts with: the account type they signed in as, or their main role. */
export default async function Home() {
  const v = await getViewer();
  if (!v) redirect('/login');
  if (!v.outlet) redirect('/ended');
  const chosen = v.readOnly ? null : await chosenAccountType();
  if (chosen && has(v, chosen)) redirect(ACCOUNT_HOME[chosen]);
  if (has(v, 'gm', 'owner')) redirect('/today');
  if (has(v, 'accountant')) redirect('/ledgers');
  if (has(v, 'staff')) redirect('/home');
  redirect('/entries');
}
