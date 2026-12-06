import { redirect } from 'next/navigation';
import { ACCOUNT_HOME, staffHome } from '../lib/account-types';
import { chosenAccountType, getViewer, has } from '../server/session';

/**
 * Everyone lands on the screen their day starts with: the account type they signed in as, or their main role. Staff at
 * an outlet that runs tables start where their duty is: a waiter on the Floor, a cook at the Station.
 */
export default async function Home() {
  const v = await getViewer();
  if (!v) redirect('/login');
  if (!v.outlet) redirect('/ended');
  const staffDay = staffHome(v.duties, v.outlet.salesSource);
  const chosen = v.readOnly ? null : await chosenAccountType();
  if (chosen && has(v, chosen)) redirect(chosen === 'staff' ? staffDay : ACCOUNT_HOME[chosen]);
  if (has(v, 'gm', 'owner')) redirect('/today');
  if (has(v, 'accountant')) redirect('/ledgers');
  if (has(v, 'staff')) redirect(staffDay);
  redirect('/entries');
}
