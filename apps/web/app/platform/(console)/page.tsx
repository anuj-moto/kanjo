import Link from 'next/link';
import { Building2, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, ListCard, PageHeader } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { listBusinesses } from '@/server/platform/businesses';
import { requirePlatformAdmin } from '@/server/platform/session';
import { onDate } from './format';

export const metadata = { title: 'Businesses' };

/** Every restaurant business on the platform, newest first: how many outlets, whether it is running, when it was set up. */
export default async function Businesses() {
  await requirePlatformAdmin();
  const businesses = await listBusinesses();
  const suspended = businesses.filter((b) => b.status === 'suspended').length;
  const add = (
    <Button asChild>
      <Link href="/platform/businesses/new">
        <Plus aria-hidden />
        New business
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Businesses"
        action={businesses.length ? add : undefined}
        subtitle={
          businesses.length
            ? `${businesses.length} ${businesses.length === 1 ? 'business' : 'businesses'}${suspended ? `, ${suspended} suspended` : ''}`
            : undefined
        }
      />
      {businesses.length ? (
        <ListCard>
          <ul className="divide-y">
            {businesses.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/platform/businesses/${b.id}`}
                  className="flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-accent/50 sm:px-5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{b.name}</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">
                      {b.outlets} {b.outlets === 1 ? 'outlet' : 'outlets'} · Set up {onDate(b.created_at)}
                    </span>
                  </span>
                  {b.status === 'suspended' ? (
                    <StatusBadge tone="stop">Suspended</StatusBadge>
                  ) : (
                    <StatusBadge tone="ok">Active</StatusBadge>
                  )}
                  <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </ListCard>
      ) : (
        <EmptyState icon={Building2} title="No businesses yet" action={add}>
          Set up the first one: the business, its first outlet and its owner, who then adds their team.
        </EmptyState>
      )}
    </>
  );
}
