import { ChefHat, CookingPot, UtensilsCrossed } from 'lucide-react';
import { menuFor, type DishRow } from '@/server/menu';
import { canManageMenu, requireViewer, today } from '@/server/session';
import { DietMark } from '@/components/kanjo/menu/diet-mark';
import { MoveButtons } from '@/components/kanjo/menu/move-buttons';
import { Money } from '@/components/kanjo/money';
import { EmptyNote, EmptyState, ListCard, PageHeader, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { moveCategoryAction, moveDishAction, moveStationAction } from './actions';
import { AvailableSwitch, CategoryButton, DishButton, GuestPageForm, StationButton } from './menu-forms';

export const metadata = { title: 'Menu' };

/** "26-27": the financial year (April to March) a business date falls in, as invoice numbers write it. */
function shortFy(date: string): string {
  const [y = 0, m = 1] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/** The menu of a floor outlet: its categories and dishes, the stations that prepare them, and the guest page. */
export default async function MenuPage() {
  const v = await requireViewer(canManageMenu);
  const canEdit = !v.readOnly;
  const m = await menuFor(v.person.id, v.outlet.id);
  const stationName = new Map(m.stations.map((s) => [s.id, s.name]));
  const dishesIn = (categoryId: string) => m.dishes.filter((d) => d.category_id === categoryId);
  const goingTo = (stationId: string) =>
    m.dishes.filter((d) => d.station_id === stationId && d.active && d.prep_minutes > 0).length;

  const dishRow = (d: DishRow & { photo_url: string | null }, i: number, all: DishRow[]) => (
    <li key={d.id} className="px-4 py-3">
      <div className="flex items-start gap-3">
        {d.photo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a public storage address, already shrunk on the phone
          <img
            src={d.photo_url}
            alt={d.name}
            loading="lazy"
            className="size-14 shrink-0 rounded-lg border bg-muted object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <DietMark diet={d.diet} />
            <span className={d.active ? 'truncate font-semibold' : 'truncate font-semibold text-muted-foreground'}>
              {d.name}
            </span>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <Money kobo={d.price_kobo} className="font-medium text-foreground" />
            {' · '}
            {d.prep_minutes > 0
              ? `${d.prep_minutes} min at ${stationName.get(d.station_id ?? '') ?? 'a station'}`
              : 'Served as it is'}
          </p>
          {d.description ? <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{d.description}</p> : null}
          {!d.active ? (
            <StatusBadge tone="quiet" className="mt-1.5">
              Off the menu
            </StatusBadge>
          ) : null}
        </div>
        <AvailableSwitch id={d.id} name={d.name} available={d.available} disabled={!canEdit} />
      </div>
      {canEdit ? (
        <div className="mt-1 flex justify-end">
          <MoveButtons id={d.id} name={d.name} first={i === 0} last={i === all.length - 1} move={moveDishAction} />
          <DishButton
            dish={d}
            photoUrl={d.photo_url}
            categoryId={d.category_id}
            categories={m.categories}
            stations={m.stations}
          />
        </div>
      ) : null}
    </li>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader title="Menu" />

      {!m.categories.length ? (
        <EmptyState icon={UtensilsCrossed} title="No dishes yet" action={canEdit ? <CategoryButton /> : undefined}>
          Start with a category, like Starters, then add its dishes.
        </EmptyState>
      ) : null}

      {m.categories.map((c, i) => {
        const dishes = dishesIn(c.id);
        return (
          <Section
            key={c.id}
            title={c.name}
            aside={
              <span className="flex items-center gap-1">
                {!c.active ? (
                  <StatusBadge tone="quiet">Hidden from guests</StatusBadge>
                ) : (
                  <span>{dishes.length === 1 ? '1 dish' : `${dishes.length} dishes`}</span>
                )}
                {canEdit ? (
                  <MoveButtons
                    id={c.id}
                    name={c.name}
                    first={i === 0}
                    last={i === m.categories.length - 1}
                    move={moveCategoryAction}
                  />
                ) : null}
                {canEdit ? <CategoryButton category={c} /> : null}
              </span>
            }
          >
            {dishes.length ? (
              <ListCard>
                <ul className="divide-y">{dishes.map((d, k) => dishRow(d, k, dishes))}</ul>
              </ListCard>
            ) : (
              <EmptyNote icon={CookingPot}>No dishes in {c.name} yet.</EmptyNote>
            )}
            {canEdit ? (
              <div className="mt-2.5">
                <DishButton categoryId={c.id} categories={m.categories} stations={m.stations} />
              </div>
            ) : null}
          </Section>
        );
      })}
      {canEdit && m.categories.length ? (
        <div className="mt-6">
          <CategoryButton />
        </div>
      ) : null}

      <Section
        title="Stations"
        aside={`${m.stations.filter((s) => s.active).length} in use`}
        description="Each dish that needs preparing goes to one station, and each station sees only its own tickets."
      >
        {m.stations.length ? (
          <ListCard>
            <ul className="divide-y">
              {m.stations.map((s, i) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className={s.active ? 'font-semibold' : 'font-semibold text-muted-foreground'}>{s.name}</div>
                    <p className="text-sm text-muted-foreground">
                      {s.kind === 'bar' ? 'Bar' : 'Kitchen'}
                      {s.active ? `, ${goingTo(s.id) === 1 ? '1 dish' : `${goingTo(s.id)} dishes`}` : ''}
                    </p>
                  </div>
                  {!s.active ? <StatusBadge tone="quiet">Switched off</StatusBadge> : null}
                  {canEdit ? (
                    <MoveButtons
                      id={s.id}
                      name={s.name}
                      first={i === 0}
                      last={i === m.stations.length - 1}
                      move={moveStationAction}
                    />
                  ) : null}
                  {canEdit ? <StationButton station={s} /> : null}
                </li>
              ))}
            </ul>
          </ListCard>
        ) : (
          <EmptyNote icon={ChefHat}>No stations yet. Add one for each place that prepares dishes.</EmptyNote>
        )}
        {canEdit ? (
          <div className="mt-2.5">
            <StationButton />
          </div>
        ) : null}
      </Section>

      <Section
        title="Guest page"
        description="What guests see when they scan the code on their table, and how their bills are numbered."
      >
        {m.settings ? (
          <GuestPageForm
            disabled={!canEdit}
            fy={shortFy(today())}
            initial={{
              guestOrdering: m.settings.guest_ordering,
              brandColour: m.settings.brand_colour,
              logoUrl: m.settings.logo_url,
              invoiceCode: m.settings.invoice_code,
            }}
          />
        ) : (
          <EmptyNote icon={UtensilsCrossed}>
            This outlet&apos;s floor settings aren&apos;t ready yet. Try again in a minute.
          </EmptyNote>
        )}
      </Section>
    </div>
  );
}
