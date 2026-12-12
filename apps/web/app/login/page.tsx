import { ChevronRight, MonitorSmartphone } from 'lucide-react';
import { signInAs } from '../actions';
import { select } from '@/server/db';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { devLoginEnabled, getViewer, today } from '@/server/session';
import { AuthShell } from '@/components/kanjo/auth/auth-shell';
import { SignInForm } from '@/components/kanjo/auth/pin-forms';
import { Welcome } from '@/components/kanjo/auth/welcome';
import { Avatar } from '@/components/kanjo/brand';
import { initials, longDate, plainName, roleLabel } from '@/components/kanjo/format';
import { PendingIndicator } from '@/components/kanjo/pending-button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';

interface Membership {
  person_id: string;
  role: string;
  duties: string[];
  active_to: string | null;
  ended_at: string | null;
  outlets: { name: string } | null;
}

// The developer list: one profile for each kind of account, so testing starts from four doors, not every seeded person.
// Each is the seeded person in supabase/seed.sql (Vikram, Kavita, Priya and Ravi) while they still hold the role; failing
// that, the first person who holds only that role.
const DEV_ROLES = [
  ['owner', 'aaaaaaaa-0000-0000-0000-000000000001'],
  ['gm', 'aaaaaaaa-0000-0000-0000-000000000003'],
  ['accountant', 'aaaaaaaa-0000-0000-0000-000000000002'],
  ['staff', 'aaaaaaaa-0000-0000-0000-000000000004'],
] as const;

function summarise(rows: Membership[], today: string) {
  const live = rows.filter(
    (r) => (!r.active_to || r.active_to >= today) && (!r.ended_at || Date.parse(r.ended_at) > Date.now()),
  );
  const ended = live.length
    ? null
    : (rows
        .map((r) => r.ended_at?.slice(0, 10) ?? r.active_to)
        .filter((d): d is string => !!d)
        .sort()
        .pop() ?? null);
  return {
    ended,
    live: live.map((r) => r.role),
    roles: [...new Set(live.map((r) => roleLabel(r.role, r.duties)))],
    outlets: [...new Set(live.map((r) => r.outlets?.name ?? 'An outlet'))],
  };
}

export const metadata = { title: 'Sign in' };

export default async function Login() {
  if (await getViewer()) redirect('/');
  const dev = devLoginEnabled();
  // Not the platform admins: they hold no place at any outlet and sign in to the console at /platform/login.
  const admins = new Set(
    dev
      ? (await select<{ person_id: string }>('service', 'platform_admins?select=person_id')).map((a) => a.person_id)
      : [],
  );
  const people = dev
    ? (await select<{ id: string; display_name: string }>('service', 'people?select=id,display_name&order=id')).filter(
        (p) => !admins.has(p.id),
      )
    : [];
  const rows = dev
    ? await select<Membership>('service', 'memberships?select=person_id,role,duties,active_to,ended_at,outlets(name)')
    : [];
  const day = today();
  const profiles = DEV_ROLES.flatMap(([role, seeded]) => {
    const live = people
      .map((p) => ({
        p,
        s: summarise(
          rows.filter((r) => r.person_id === p.id),
          day,
        ),
      }))
      .filter(({ s }) => s.live.includes(role));
    const pick =
      live.find(({ p }) => p.id === seeded) ?? live.find(({ s }) => s.live.every((r) => r === role)) ?? live[0];
    return pick ? [pick] : [];
  });
  // The first visit on a device opens on the welcome slides; after that, straight to signing in.
  const welcomed = (await cookies()).get('kanjo_welcomed')?.value === '1';

  const page = (
    <AuthShell>
      <h1 className="font-title text-2xl font-semibold text-foreground">Welcome back</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        Pick your account type, then sign in with your phone number and 6-digit PIN.
      </p>
      <SignInForm />

      {dev ? (
        <section className="mt-12 border-t pt-8">
          <h2 className="text-base font-semibold">Local development: sign in as</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Only on a local database. The live app has the PIN sign-in above only.
          </p>
          <Card className="mt-5 gap-0 overflow-hidden py-0">
            <ul className="divide-y">
              {profiles.map(({ p, s }) => {
                return (
                  <li key={p.id}>
                    <form action={signInAs}>
                      <input type="hidden" name="personId" value={p.id} />
                      <button className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-accent/50">
                        <Avatar text={initials(p.display_name)} muted={!!s.ended} />
                        <span className="min-w-0 flex-1">
                          <span
                            className={s.ended ? 'block font-semibold text-muted-foreground' : 'block font-semibold'}
                          >
                            {plainName(p.display_name)}
                          </span>
                          <span className="mt-1.5 flex flex-wrap gap-1.5">
                            {s.ended ? (
                              <Badge variant="muted">Access ended {longDate(s.ended)}</Badge>
                            ) : (
                              s.roles.map((r) => (
                                <Badge key={r} variant="secondary">
                                  {r}
                                </Badge>
                              ))
                            )}
                          </span>
                          {s.outlets.length ? (
                            <span className="mt-1.5 block truncate text-sm text-muted-foreground">
                              {s.outlets.join(' and ')}
                            </span>
                          ) : null}
                        </span>
                        <PendingIndicator
                          idle={<ChevronRight aria-hidden className="size-5 text-muted-foreground" />}
                        />
                      </button>
                    </form>
                  </li>
                );
              })}
            </ul>
          </Card>
          <p className="mt-6 flex items-start gap-2 text-sm text-muted-foreground">
            <MonitorSmartphone aria-hidden className="mt-0.5 size-4 shrink-0" />
            This list appears only while KANJO_DEV_LOGIN=1 and the database is local. The local PINs are in
            supabase/seed.sql.
          </p>
        </section>
      ) : null}
    </AuthShell>
  );
  return welcomed ? page : <Welcome>{page}</Welcome>;
}
