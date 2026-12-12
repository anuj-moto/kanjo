import { execFileSync } from 'node:child_process';
import { devices, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { test, expect, fitsTheScreen, signIn, toast } from './fixtures';
import { world, type FloorWorld, type Person } from '../test/support/world';
import { setUpFloor, unknownTableCode, type DishSpec, type FloorMenu } from '../test/support/floor-menu';
import { waitForApi } from '../test/support/stack';

// One table's night at a restaurant that runs its own tables, on three phones at once: the guest's (no sign-in, the
// table's QR code), the waiter's and the cook's. The guest orders; the waiter accepts with the number of guests; the
// cook starts it and marks it ready; the waiter serves; the guest orders more and asks for the bill; the waiter shows
// the bill and takes it in two parts, cash with a tip and UPI; the table is free and the guest's phone says the bill is
// closed. A card that has just arrived on the Floor keeps its buttons disabled for a moment; the clicks wait for them.
//
// It runs twice. In the ordinary run (npm run test:e2e) the screens poll every second. In the live run
// (npm run test:e2e:live, playwright.live.config.ts, project "live") Realtime is on and polling is back to its slow
// default, so a screen that updates in time can only have been told by Realtime; the live run also stops the test
// stack's gateway to check what a guest sees when the database can't be reached.
//
// The bill: GST 5% (a new business's rate), no service charge.
//   First order  1 × Paneer butter masala ₹320 + 2 × Fresh lime soda ₹120 = ₹560; with GST ₹588.
//   Second order 2 × Butter naan ₹60 = ₹120. Dishes ₹680, CGST ₹17 + SGST ₹17, total ₹714.
//   Paid: cash ₹400 with a ₹20 tip from ₹500 given (₹80 change), and UPI ₹314.

const DISHES: DishSpec[] = [
  { category: 'Mains', name: 'Paneer butter masala', price_kobo: 32000, prep_minutes: 15, station: 'Kitchen' },
  { category: 'Breads', name: 'Butter naan', price_kobo: 6000, prep_minutes: 6, station: 'Kitchen' },
  // Nothing to prepare: no station, ready the moment the order is accepted.
  { category: 'Drinks', name: 'Fresh lime soda', price_kobo: 12000, prep_minutes: 0, station: null },
];
const TABLE = '5';
const TABLE_NAME = `Table ${TABLE}`;
/** A spare table for the database-down check, so it doesn't depend on how the night went. */
const SPARE = '6';
/** The guest page's own words for a code that doesn't work (app/t/[token]/guard.ts, not-found.tsx). */
const GONE = 'This table’s code isn’t working. Please ask your waiter.';
const BROKE = 'Something went wrong. Try again.';
/** The Kanjō test stack's gateway, the only container this file may stop (supabase/test-stack, project kanjo-test). */
const GATEWAY = 'supabase_kong_kanjo-test';

let w: FloorWorld;
let menu: FloorMenu;
test.beforeAll(async () => {
  w = world('E2E table service', { salesSource: 'tables' });
  menu = await setUpFloor(w, DISHES, 6);
});

const isLive = () => test.info().project.name === 'live';
/** How long one screen may take to show what another did: in the live run a ping is the only way in time. */
const across = () => ({ timeout: isLive() ? 8_000 : 10_000 });

/** A staff phone of its own (a separate browser), signed in, with its own watch for console errors. */
async function staffPhone(browser: Browser, baseURL: string | undefined, person: Person) {
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  await signIn(context, person);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return { context, page, problems };
}

/** One dish row on the guest's orders: its count, name and progress word ("1 × Paneer butter masala … Ready"). */
const guestRow = (guest: Page, dish: string): Locator => guest.locator('#orders li li').filter({ hasText: dish });

test('a table’s night: the guest orders, the waiter and the cook carry it, and the bill is paid in two parts with a tip', async ({
  page: guest,
  browser,
  baseURL,
}) => {
  test.setTimeout(isLive() ? 180_000 : 120_000);
  const token = menu.tables[TABLE]!.token;
  const waiter = await staffPhone(browser, baseURL, w.people.waiter);
  const cook = await staffPhone(browser, baseURL, w.people.cook);
  const contexts: BrowserContext[] = [waiter.context, cook.context];

  try {
    // ---------------------------------------------------------------- the staff open their screens
    await waiter.page.goto('/floor');
    await expect(waiter.page.getByRole('heading', { level: 1, name: 'Floor' })).toBeVisible();
    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Free` })).toBeVisible();
    // A first tap, as a waiter's would be: a phone allows the alert's buzz only after one.
    await waiter.page.getByRole('heading', { level: 1, name: 'Floor' }).click();

    await cook.page.goto('/station');
    // A floor outlet comes with Kitchen and Bar; the first is shown.
    await expect(cook.page.getByRole('heading', { level: 1, name: 'Kitchen' })).toBeVisible();
    await expect(
      cook.page.getByRole('tablist', { name: 'Stations' }).getByRole('tab', { name: 'Kitchen' }),
    ).toHaveAttribute('aria-selected', 'true');
    await cook.page.getByRole('heading', { level: 1, name: 'Kitchen' }).click();

    if (isLive()) {
      // Realtime connected: both screens say so before anything happens.
      await expect(waiter.page.getByText(/(someone|Nothing waiting)\. Live\./)).toBeVisible({ timeout: 15_000 });
      await expect(cook.page.getByText(/tickets?\. Live/)).toBeVisible({ timeout: 15_000 });
    }

    // ---------------------------------------------------------------- the guest scans the code and orders
    const firstFeed = guest.waitForResponse((r) => r.url().endsWith(`/t/${token}/feed`) && r.status() === 200);
    await guest.goto(`/t/${token}`);
    await expect(guest.getByRole('heading', { level: 1, name: w.name })).toBeVisible();
    await expect(guest.getByText(TABLE_NAME, { exact: true })).toBeVisible();
    await firstFeed; // the phone now has its device cookie

    await guest.getByRole('button', { name: 'Add Paneer butter masala' }).click();
    await guest.getByRole('button', { name: 'Add Fresh lime soda' }).click();
    await guest.getByRole('button', { name: 'One more Fresh lime soda' }).click();
    const bar = guest.getByRole('button', { name: /View order/ });
    await expect(bar).toContainText('3 items');
    await expect(bar).toContainText('₹560');
    await bar.click();
    const cart = guest.getByRole('dialog', { name: 'Your order' });
    await expect(cart.getByText('Paneer butter masala')).toBeVisible();
    await cart.getByRole('button', { name: 'Place order' }).click();
    await expect(cart).toBeHidden();
    await expect(guest.getByRole('heading', { name: 'Your orders' })).toBeVisible();
    await expect(guest.locator('#orders').getByText('Sent to your waiter').first()).toBeVisible();

    // ---------------------------------------------------------------- the waiter accepts, for three guests
    const newOrder = waiter.page.getByRole('article', { name: `New order at ${TABLE_NAME}` });
    await expect(newOrder).toBeVisible(across());
    await expect(newOrder).toContainText('From a guest’s phone');
    await expect(newOrder).toContainText('Paneer butter masala');
    await expect(newOrder).toContainText('Fresh lime soda');
    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Order waiting` })).toBeVisible();
    await newOrder.getByRole('button', { name: 'Accept' }).click();
    // A table with no open bill yet: how many guests (it starts at the table's seats).
    const covers = waiter.page.getByRole('dialog', { name: `Accept: ${TABLE_NAME}` });
    const guests = covers.getByRole('textbox', { name: 'Guests' });
    await expect(guests).toHaveValue('4');
    await guests.fill('3');
    await expect(guests).toHaveValue('3');
    await covers.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(toast(waiter.page, `Accepted: ${TABLE_NAME}`)).toBeVisible();
    await expect(covers).toBeHidden();
    await expect(newOrder).toHaveCount(0);

    // The guest's phone joins the table's bill: the order's progress, and the bill so far with GST.
    await expect(guest.getByRole('heading', { name: 'Your table’s orders' })).toBeVisible(across());
    await expect(guestRow(guest, 'Paneer butter masala')).toContainText('Accepted');
    await expect(guestRow(guest, 'Fresh lime soda')).toContainText('Ready'); // nothing to prepare
    await expect(guestRow(guest, 'Fresh lime soda')).toContainText('2 ×');
    const billSoFar = guest.locator('#orders').getByRole('heading', { name: 'Your bill so far' }).locator('..');
    await expect(billSoFar).toContainText('₹588');

    // ---------------------------------------------------------------- the cook starts it and marks it ready
    const freshTicket = cook.page
      .getByRole('region', { name: 'New', exact: true })
      .getByRole('article', { name: TABLE_NAME });
    await expect(freshTicket).toBeVisible(across());
    await expect(freshTicket).toContainText('Paneer butter masala');
    await expect(freshTicket).not.toContainText('Fresh lime soda'); // no station prepares it
    await freshTicket.getByRole('button', { name: 'Start' }).click();
    const cooking = cook.page
      .getByRole('region', { name: 'Preparing', exact: true })
      .getByRole('article', { name: TABLE_NAME });
    await expect(cooking).toContainText('Paneer butter masala');
    await expect(guestRow(guest, 'Paneer butter masala')).toContainText('Preparing', across());
    // The soda waits to be taken out, so the floor shows the table as Ready (the most urgent of its states).
    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Ready` })).toBeVisible(across());
    await cooking.getByRole('button', { name: 'Ready' }).click();
    await expect(
      cook.page.getByRole('region', { name: 'Ready', exact: true }).getByRole('article', { name: TABLE_NAME }),
    ).toContainText('Paneer butter masala');
    await expect(guestRow(guest, 'Paneer butter masala')).toContainText('Ready', across());

    // ---------------------------------------------------------------- the waiter serves
    const ready = waiter.page.getByRole('article', { name: `Food ready for ${TABLE_NAME}` });
    await expect(ready).toContainText('Paneer butter masala', across());
    await expect(ready).toContainText('Fresh lime soda');
    await ready.getByRole('button', { name: 'Mark served' }).click();
    await expect(toast(waiter.page, `Served: ${TABLE_NAME}`)).toBeVisible();
    await expect(ready).toHaveCount(0);
    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Served` })).toBeVisible();
    await expect(guestRow(guest, 'Paneer butter masala')).toContainText('Served', across());
    await expect(guestRow(guest, 'Fresh lime soda')).toContainText('Served');
    await expect(
      cook.page.getByRole('region', { name: 'Ready', exact: true }).getByRole('article', { name: TABLE_NAME }),
    ).toHaveCount(0, across());

    // ---------------------------------------------------------------- the guest orders more
    await guest.getByRole('button', { name: 'Add Butter naan' }).click();
    await guest.getByRole('button', { name: 'One more Butter naan' }).click();
    await expect(bar).toContainText('2 items');
    await expect(bar).toContainText('₹120');
    await bar.click();
    await cart.getByRole('button', { name: 'Place order' }).click();
    await expect(cart).toBeHidden();
    await expect(guest.locator('#orders').getByText('Sent to your waiter').first()).toBeVisible();

    // The table already has its bill: Accept sends it straight to the kitchen, without asking how many guests.
    await expect(newOrder).toBeVisible(across());
    await expect(newOrder).toContainText('Butter naan');
    await newOrder.getByRole('button', { name: 'Accept' }).click();
    await expect(toast(waiter.page, `Accepted: ${TABLE_NAME}`).last()).toBeVisible();
    await expect(newOrder).toHaveCount(0);
    await expect(covers).toHaveCount(0);

    const naanTicket = cook.page
      .getByRole('region', { name: 'New', exact: true })
      .getByRole('article', { name: TABLE_NAME })
      .filter({ hasText: 'Butter naan' });
    await expect(naanTicket).toBeVisible(across());
    await naanTicket.getByRole('button', { name: 'Start' }).click();
    await cook.page
      .getByRole('region', { name: 'Preparing', exact: true })
      .getByRole('article', { name: TABLE_NAME })
      .filter({ hasText: 'Butter naan' })
      .getByRole('button', { name: 'Ready' })
      .click();
    await expect(
      cook.page.getByRole('region', { name: 'Ready', exact: true }).getByRole('article', { name: TABLE_NAME }),
    ).toContainText('Butter naan');

    await expect(ready).toContainText('Butter naan', across());
    await ready.getByRole('button', { name: 'Mark served' }).click();
    await expect(ready).toHaveCount(0);
    await expect(guestRow(guest, 'Butter naan')).toContainText('Served', across());
    await expect(guestRow(guest, 'Butter naan')).toContainText('2 ×');

    // ---------------------------------------------------------------- the guest asks for the bill
    await expect(billSoFar).toContainText('₹714');
    await guest.getByRole('button', { name: 'Ask for the bill' }).click();
    await expect(guest.getByText('Your waiter is bringing the bill', { exact: true })).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Ask for the bill' })).toHaveCount(0);

    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Asked for the bill` })).toBeVisible(across());
    await waiter.page.getByRole('link', { name: 'Show bill' }).click();
    await expect(waiter.page).toHaveURL(/\/floor\/visit\/[0-9a-f-]{36}$/);
    await expect(waiter.page.getByRole('heading', { level: 1, name: TABLE_NAME })).toBeVisible();
    await expect(waiter.page.getByText('3 guests, opened')).toBeVisible();

    // The bill, turned round to the guest: the dishes, GST in halves, the total; no number until it's paid.
    await waiter.page.getByRole('button', { name: 'Show bill' }).click();
    const shown = waiter.page.getByRole('dialog');
    await expect(shown).toContainText(`${TABLE_NAME}, 3 guests`);
    await expect(shown).toContainText('The bill number is given when it’s paid');
    await expect(shown.getByRole('row').filter({ hasText: 'Paneer butter masala' })).toContainText('₹320');
    await expect(shown.getByRole('row').filter({ hasText: 'Fresh lime soda' })).toContainText('₹240');
    await expect(shown.getByRole('row').filter({ hasText: 'Butter naan' })).toContainText('₹120');
    await expect(shown).toContainText('Taxable value₹680');
    await expect(shown).toContainText('CGST 2.5%₹17');
    await expect(shown).toContainText('SGST 2.5%₹17');
    await expect(shown).toContainText('Total₹714');
    await shown.getByRole('button', { name: 'Close' }).click();
    await expect(shown).toBeHidden();

    // Printed for the guest to check, on the receipt printer: the same figures, marked not yet paid; back to the table.
    await waiter.page.getByRole('link', { name: 'Print bill' }).click();
    const receipt = waiter.page.getByRole('article', { name: 'Printed bill' });
    await expect(receipt).toContainText('Bill, not yet paid');
    await expect(receipt).toContainText('Total₹714');
    await expect(waiter.page.getByRole('button', { name: 'Print' })).toBeEnabled();
    await waiter.page.getByRole('link', { name: TABLE_NAME }).click();
    await expect(waiter.page.getByRole('heading', { level: 1, name: TABLE_NAME })).toBeVisible();

    // ---------------------------------------------------------------- the waiter takes it in two parts, with a tip
    await waiter.page.getByRole('button', { name: 'Take payment' }).click();
    const pay = waiter.page.getByRole('dialog', { name: `Take payment: ${TABLE_NAME}` });
    await expect(pay.locator('#pay-0-amount')).toHaveValue('714'); // the whole bill in cash, to start with
    await pay.locator('#pay-0-amount').fill('400');
    await pay.locator('#pay-0-tip').fill('20');
    await pay.locator('#pay-0-given').fill('500');
    await expect(pay.getByRole('status').filter({ hasText: 'Change:' })).toContainText('₹80');
    await expect(pay.getByText('Left to pay')).toContainText('₹314');
    await pay.getByRole('button', { name: 'Split' }).click();
    await expect(pay.locator('#pay-1-amount')).toHaveValue('314'); // what was left
    await pay
      .getByRole('radiogroup', { name: "Part 2: how it's paid" })
      .getByRole('radio', { name: 'UPI or transfer' })
      .click();
    await expect(pay.locator('#pay-1-given')).toHaveCount(0); // cash given is only for cash
    await expect(pay.getByText('Adds up to the total')).toBeVisible();
    await expect(pay.getByText('Tips on top:')).toContainText('₹20');
    await pay.getByRole('button', { name: 'Confirm ₹714' }).click();

    await expect(waiter.page.getByRole('heading', { name: 'Paid: ₹714' })).toBeVisible();
    await expect(
      waiter.page.getByText(new RegExp(`^Bill number [A-Z0-9]{1,3}/[0-9-]+/000001\\. ${TABLE_NAME} is free\\.$`)),
    ).toBeVisible();
    await expect(waiter.page.getByRole('status').filter({ hasText: 'Change to give back' })).toContainText('₹80');
    await waiter.page.getByRole('button', { name: 'Done' }).click();
    await expect(waiter.page.getByText('Paid', { exact: true }).first()).toBeVisible();

    // ---------------------------------------------------------------- the table is free; the guest's bill is closed
    await waiter.page.goto('/floor');
    await expect(waiter.page.getByRole('link', { name: `${TABLE_NAME}: Free` })).toBeVisible();

    await expect(guest.getByRole('heading', { name: 'Your bill so far' })).toHaveCount(0, across());
    // The phone says why its orders went (and reads it out): the bill is closed.
    await expect(guest.getByText('Your bill is closed. Thank you!')).toBeVisible();
    await expect(guest.getByText('Your waiter is bringing the bill', { exact: true })).toHaveCount(0);
    await expect(guest.getByRole('heading', { name: 'Your table’s orders' })).toHaveCount(0);
    // The menu stays, for the next guests at the table.
    await expect(guest.getByRole('button', { name: 'Add Paneer butter masala' })).toBeVisible();

    await expect(cook.page.getByText('No new tickets')).toBeVisible();

    for (const phone of [waiter, cook]) {
      expect(phone.problems, 'console errors or uncaught exceptions on a staff phone').toEqual([]);
      await fitsTheScreen(phone.page);
    }
  } finally {
    for (const c of contexts) await c.close();
  }
});

test('an unknown table code shows the not-found page, and its feed answers 404', async ({ browser, baseURL }) => {
  // A browser of its own: the 404s are expected here, and the browser logs each one as a console error.
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  try {
    const p = await context.newPage();
    const code = unknownTableCode();
    await p.goto(`/t/${code}`);
    await expect(p.getByRole('heading', { level: 1, name: 'This table’s code isn’t working' })).toBeVisible();
    await expect(p.getByText('Please ask your waiter.')).toBeVisible();
    await expect(p.getByRole('button', { name: /^Add / })).toHaveCount(0);

    for (const bad of [code, 'not-a-table-code']) {
      const feed = await context.request.get(`/t/${bad}/feed`);
      expect(feed.status()).toBe(404);
      expect(await feed.json()).toEqual({ error: GONE });
    }
  } finally {
    await context.close();
  }
});

test('the floor’s back office opens: the owner’s Menu, Tables and the QR sheet (a code per table), the accountant’s Table bills', async ({
  browser,
  baseURL,
}) => {
  const owner = await staffPhone(browser, baseURL, w.people.owner);
  const accountant = await staffPhone(browser, baseURL, w.people.accountant);
  try {
    await owner.page.goto('/menu');
    await expect(owner.page.getByRole('heading', { level: 1, name: 'Menu' })).toBeVisible();
    await expect(owner.page.getByText('Paneer butter masala').first()).toBeVisible();

    await owner.page.goto('/tables');
    await expect(owner.page.getByRole('heading', { level: 1, name: 'Tables' })).toBeVisible();
    await expect(owner.page.getByText(TABLE_NAME, { exact: true })).toBeVisible();

    // The print sheet: one QR code for each table in use, each named as the screens name it.
    const tables = Object.keys(menu.tables).length;
    await owner.page.goto('/tables/print');
    await expect(owner.page.getByText(`${tables} codes, six to an A4 page`)).toBeVisible();
    await expect(owner.page.getByRole('img', { name: /^QR code for / })).toHaveCount(tables);
    await expect(owner.page.getByRole('img', { name: `QR code for ${TABLE_NAME}`, exact: true })).toHaveCount(1);
    await expect(owner.page.locator('.kanjo-print-table').filter({ hasText: TABLE_NAME })).toHaveCount(1);

    await accountant.page.goto('/table-bills');
    await expect(accountant.page.getByRole('heading', { level: 1, name: 'Table bills' })).toBeVisible();

    for (const phone of [owner, accountant])
      expect(phone.problems, 'console errors or uncaught exceptions').toEqual([]);
    await fitsTheScreen(accountant.page);
  } finally {
    await owner.context.close();
    await accountant.context.close();
  }
});

/** docker stop/start, only ever on the Kanjō test stack's own containers. */
function docker(action: 'stop' | 'start', container: string) {
  if (!/^supabase_[a-z_]+_kanjo-test$/.test(container))
    throw new Error(`Refusing to ${action} ${container}: only the Kanjō test stack's containers`);
  execFileSync('docker', [action, container], { stdio: ['ignore', 'pipe', 'pipe'] });
}

test.describe('with the database out of reach', () => {
  // Last in the file, alone (the live run has one worker): it takes the test stack's gateway away for everyone.
  test.describe.configure({ mode: 'serial' });

  test('the guest page shows its own plain error screen, and comes back with Try again', async ({
    browser,
    baseURL,
  }) => {
    test.skip(
      !isLive(),
      'Only in the live run (npm run test:e2e:live): it stops the test stack’s gateway, so nothing may run beside it.',
    );
    test.setTimeout(150_000);
    const token = menu.tables[SPARE]!.token;
    // A browser of its own: the failures on the way are expected, and logged as console errors.
    const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
    try {
      const p = await context.newPage();
      await p.goto(`/t/${token}`);
      await expect(p.getByRole('heading', { level: 1, name: w.name })).toBeVisible();

      try {
        docker('stop', GATEWAY);
        await p.reload();
        // The guest page's own error screen, not the app-wide one ("Kanjō didn’t load"), and no stack or technical words.
        await expect(p.getByRole('heading', { level: 1 })).toHaveText('The menu didn’t load', { timeout: 30_000 });
        await expect(p.getByText('Check your connection and try again, or ask your waiter.')).toBeVisible();
        await expect(p.getByRole('button', { name: 'Try again' })).toBeVisible();
        const text = await p.locator('body').innerText();
        expect(text).not.toMatch(/\bat \S+ \(|Error:|ECONNREFUSED|fetch failed|supabase|postgres|digest|stack/i);

        // The feed says the same in plain words.
        const feed = await context.request.get(`/t/${token}/feed`);
        expect(feed.status()).toBe(500);
        expect(await feed.json()).toEqual({ error: BROKE });
      } finally {
        docker('start', GATEWAY);
        await waitForApi();
      }

      await p.getByRole('button', { name: 'Try again' }).click();
      await expect(p.getByRole('heading', { level: 1, name: w.name })).toBeVisible({ timeout: 20_000 });
      await expect(p.getByText(`Table ${SPARE}`, { exact: true })).toBeVisible();
      await expect(p.getByRole('button', { name: 'Add Paneer butter masala' })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
