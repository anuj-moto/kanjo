import { ChevronRight } from 'lucide-react';
import { viewAs } from '../../actions';
import { select } from '../../../server/db';
import { has, requireViewer } from '../../../server/session';
import { withinDates, type AccessDates } from '../../../server/dates';
import { Avatar } from '@/components/kanjo/brand';
import { initials } from '@/components/kanjo/format';
import { PendingIndicator } from '@/components/kanjo/pending-button';
import { PageHeader } from '@/components/kanjo/primitives';
import { Card } from '@/components/ui/card';

export default async function ViewAs() {
  const v = await requireViewer((v) => v.canViewAs && !v.readOnly);
  // Names of the people on this outlet. People's own rows are private to them, so the list comes through the server.
  // View-as only works for people at an outlet the signed-in person owns, so a viewer who is not an owner here is sent to switch.
  const owner = has(v, 'owner');
  const members = !owner
    ? []
    : await select<{
        person_id: string;
        role: string;
        active_from: string;
        active_to: string | null;
        ended_at: string | null;
        people: { display_name: string } | null;
      }>(
        'service',
        `memberships?select=person_id,role,active_from,active_to,ended_at,people!memberships_person_id_fkey(display_name)&outlet_id=eq.${v.outlet.id}&person_id=neq.${v.signedIn.id}&order=person_id`,
      );
  // Only people with a live place here (within their dates, not switched off): view-as refuses anyone else.
  const live = members.filter((m: AccessDates) => withinDates(m));
  const people = [...new Map(live.map((m) => [m.person_id, m.people?.display_name ?? 'Someone'])).entries()];

  return (
    <div className="max-w-md">
      <PageHeader title="View as" />
      {!owner ? (
        <p className="text-muted-foreground">Switch to an outlet you own to see the app as someone who works there.</p>
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          <ul className="divide-y">
            {people.map(([id, name]) => (
              <li key={id}>
                <form action={viewAs}>
                  <input type="hidden" name="personId" value={id} />
                  <button className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-accent/50">
                    <Avatar text={initials(name)} />
                    <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
                    <PendingIndicator idle={<ChevronRight aria-hidden className="size-5 text-muted-foreground" />} />
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
