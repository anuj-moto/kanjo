import { cache, type CSSProperties } from 'react';
import type { Metadata, Viewport } from 'next';
import { notFound, unstable_rethrow } from 'next/navigation';
import { cn } from 'cn';
import { DishControl, GuestTable } from '@/components/kanjo/guest/guest-table';
import { Money } from '@/components/kanjo/money';
import { PRODUCT_NAME } from '@/lib/brand';
import {
  NO_DEVICE,
  isTableCode,
  knownDevice,
  menu,
  menuImage,
  view,
  type MenuCategory,
  type MenuDish,
} from '@/server/guest';
import { DietMark } from '@/components/kanjo/menu/diet-mark';
import { liveConfig } from '@/server/live';
import { tableName } from '@/components/kanjo/floor/lines';

// A table's QR code opens this page on the guest's own phone: the restaurant's menu in its own name and colour, outside
// the signed-in app (no shell, no sign-in). The menu is rendered here; the cart and the orders' progress are the one
// client component, GuestTable. An unknown or switched-off code, or an outlet that doesn't run tables, is a plain 404.

type Props = { params: Promise<{ token: string }> };

/** The table behind the code, as this phone sees it: read once per request (the metadata, viewport and page share it). */
const load = cache(async (token: string) => {
  if (!isTableCode(token)) return null;
  const device = await knownDevice();
  const state = await view(token, device ?? NO_DEVICE);
  return state ? { state, fresh: device === null } : null;
});

const NOINDEX = { index: false, follow: false };

// The metadata and the viewport never fail the page: a database that doesn't answer gives the plain defaults here, and
// the page body's own read then throws into this segment's error screen ("The menu didn't load"), not the global one.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  let got: Awaited<ReturnType<typeof load>>;
  try {
    got = await load((await params).token);
  } catch (e) {
    unstable_rethrow(e);
    return { title: { absolute: PRODUCT_NAME }, robots: NOINDEX };
  }
  if (!got) return { title: { absolute: 'Not found' }, robots: NOINDEX };
  const name = got.state.outlet.name;
  return {
    title: { absolute: name },
    applicationName: name,
    appleWebApp: { capable: true, title: name, statusBarStyle: 'default' },
    robots: NOINDEX,
  };
}

/** The phone's browser bar in the restaurant's colour. */
export async function generateViewport({ params }: Props): Promise<Viewport> {
  let got: Awaited<ReturnType<typeof load>>;
  try {
    got = await load((await params).token);
  } catch (e) {
    unstable_rethrow(e);
    return {};
  }
  return got ? { themeColor: brand(got.state.outlet.brand_colour).bg } : {};
}

const PLAIN_BRAND = '#1f2328'; // a restaurant that hasn't chosen a colour: plain charcoal
const DARK_TEXT = '#111111';

/** Relative luminance (WCAG 2) of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The restaurant's colour, and the text that reads on it: white or near-black, whichever contrasts more. */
function brand(colour: string | null): { bg: string; fg: string } {
  const bg = colour && /^#[0-9a-f]{6}$/i.test(colour) ? colour : PLAIN_BRAND;
  const l = luminance(bg);
  const white = 1.05 / (l + 0.05);
  const dark = (l + 0.05) / (luminance(DARK_TEXT) + 0.05);
  return { bg, fg: white >= dark ? '#ffffff' : DARK_TEXT };
}

export default async function GuestPage({ params }: Props) {
  const { token } = await params;
  const got = await load(token);
  if (!got) notFound();
  const { state, fresh } = got;
  const categories = await menu(state.outlet.id, state.menu_rev);
  const { bg, fg } = brand(state.outlet.brand_colour);
  const logo = menuImage(state.outlet.logo_path);
  const dishes = categories.flatMap((c) => c.dishes.map(({ id, name, price_kobo }) => ({ id, name, price_kobo })));

  return (
    <div style={{ '--g-brand': bg, '--g-on-brand': fg } as CSSProperties} className="min-h-dvh">
      <header className="bg-[var(--g-brand)] px-4 pt-[calc(env(safe-area-inset-top)+1.25rem)] pb-5 text-[var(--g-on-brand)]">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          {/* At the top of the page, so not lazy. */}
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- a public storage address, not set up for next/image
            <img
              src={logo}
              alt={`${state.outlet.name} logo`}
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-xl bg-white object-contain p-1"
            />
          ) : null}
          <div className="min-w-0">
            <h1 className="font-title text-xl leading-tight font-semibold break-words">{state.outlet.name}</h1>
            <p className="mt-0.5 text-[0.9375rem] font-medium opacity-90">{tableName(state.table.label)}</p>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 pb-8">
        <GuestTable token={token} initial={state} fresh={fresh} config={liveConfig()} dishes={dishes}>
          <Menu categories={categories} />
        </GuestTable>
      </main>
      {/* Room underneath for the cart bar. */}
      <footer className="mx-auto max-w-xl px-4 pb-[calc(env(safe-area-inset-bottom)+6.5rem)] text-center text-xs text-muted-foreground">
        Powered by {PRODUCT_NAME}
      </footer>
    </div>
  );
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground';

function Menu({ categories }: { categories: MenuCategory[] }) {
  return (
    <section id="menu" aria-labelledby="menu-title" className="mt-8 scroll-mt-2">
      <h2 id="menu-title" className="font-title text-lg leading-tight font-medium">
        Menu
      </h2>
      {categories.length === 0 ? (
        <p className="mt-3 text-muted-foreground">The menu isn’t ready yet. Please ask your waiter.</p>
      ) : null}
      {categories.length > 1 ? (
        <nav
          aria-label="Menu sections"
          className="sticky top-0 z-20 -mx-4 mt-2 bg-background/95 px-4 py-2 backdrop-blur-md"
        >
          <ul className="flex [scrollbar-width:none] gap-2 overflow-x-auto">
            {categories.map((c) => (
              <li key={c.id} className="shrink-0">
                <a
                  href={`#c-${c.id}`}
                  className={cn(
                    'inline-flex h-11 items-center rounded-md border bg-card px-4 text-sm font-semibold whitespace-nowrap',
                    FOCUS,
                  )}
                >
                  {c.name}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {categories.map((c) => (
        <section key={c.id} id={`c-${c.id}`} aria-labelledby={`h-${c.id}`} className="scroll-mt-16 pt-5">
          <h3 id={`h-${c.id}`} className="font-title text-xl leading-tight font-medium">
            {c.name}
          </h3>
          <ul className="mt-3 divide-y rounded-2xl bg-card">
            {c.dishes.map((d) => (
              <li key={d.id}>
                <Dish dish={d} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

function Dish({ dish }: { dish: MenuDish }) {
  return (
    <div className="flex gap-3 p-4">
      <div className="min-w-0 flex-1">
        {dish.diet ? <DietMark diet={dish.diet} labelled className="mb-1" /> : null}
        <h4 className="font-title text-[1.1875rem] leading-snug font-medium">{dish.name}</h4>
        {dish.description ? <p className="mt-1 text-sm text-muted-foreground">{dish.description}</p> : null}
        <p className="mt-2">
          <Money kobo={dish.price_kobo} className="font-semibold" />
          {dish.prep_minutes > 0 ? (
            <span className="text-sm text-muted-foreground"> · About {dish.prep_minutes} min</span>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between gap-3">
        {dish.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- a public storage address, not set up for next/image
          <img
            src={dish.photo}
            alt={dish.name}
            width={96}
            height={96}
            loading="lazy"
            decoding="async"
            className="size-24 rounded-xl bg-muted object-cover"
          />
        ) : null}
        <DishControl id={dish.id} name={dish.name} />
      </div>
    </div>
  );
}
