import { randomUUID } from 'node:crypto';
import { test, expect, signIn } from './fixtures';
import type { Page } from '@playwright/test';
import { makePin } from '@kanjo/core';
import { psql } from '../test/support/stack';
import { sqlText, world, type World } from '../test/support/world';

// The platform console on a phone: a platform admin signs in at /platform with phone number and PIN, sets up a
// business (its first outlet and its owner), and sees the owner's temporary PIN this once; the owner then signs in
// with it and must choose their own. A restaurant's own people never get into the console.
// The wordmark's visible letters are "Kanjo" with a drawn macron, so it is found by its accessible name, never by text.

const tag = randomUUID().slice(0, 4);
/** A ten-digit Indian mobile number as typed (India, +91, is picked), starting 7, not anyone's yet. */
const mobile = () => `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const admin = { id: randomUUID(), name: 'Meera (platform)', phone: mobile(), pin: makePin() };
const business = `Chai Junction ${tag}`;
const owner = { name: 'Rohan Kapoor', phone: mobile() };

let w: World;
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  // Platform admins are written straight into the test stack: bootstrap_platform_admin is for an empty platform only.
  psql(`
    insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values
      (${sqlText(admin.id)}, ${sqlText(admin.name)}, ${sqlText(`+91${admin.phone}`)}, extensions.crypt(${sqlText(admin.pin)}, extensions.gen_salt('bf', 4)), now());
    insert into public.platform_admins (person_id) values (${sqlText(admin.id)});
  `);
  w = world('E2E platform');
});

/** Phone number, then PIN, on a sign-in form; `type` picks the account type on the restaurant app's own sign-in. */
async function enterPin(page: Page, phone: string, pin: string, type?: string) {
  await page.evaluate(() => {
    localStorage.removeItem('kanjo-platform-phone');
    localStorage.removeItem('kanjo-last-phone');
  });
  await page.reload();
  if (type) await page.getByRole('radio', { name: type }).click();
  await page.getByLabel('Phone number').fill(phone);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('PIN, 6 digits').fill(pin);
}

test("a restaurant's owner, signed in to the app, is sent to the console's own sign-in", async ({ page, context }) => {
  await signIn(context, w.people.owner);
  await page.goto('/platform');
  await expect(page).toHaveURL(/\/platform\/login$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Platform sign-in' })).toBeVisible();
});

test('a platform admin signs in, sets up a business and sees the temporary PIN once; the owner signs in with it and must choose their own', async ({
  page,
  context,
}) => {
  await context.clearCookies();
  await page.goto('/platform');
  await expect(page).toHaveURL(/\/platform\/login$/);
  await expect(page.getByRole('img', { name: 'Kanjō' }).first()).toBeVisible();
  await enterPin(page, admin.phone, admin.pin);
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Businesses' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Kanjō' }).first()).toBeVisible();

  await page.getByRole('link', { name: 'New business' }).click();
  await expect(page).toHaveURL(/\/platform\/businesses\/new$/);
  await page.getByLabel('Business name').fill(business);
  await page.getByRole('combobox', { name: 'State' }).click();
  await page.getByRole('option', { name: 'Maharashtra' }).click();
  await page.getByLabel('Outlet name').fill(`${business} Andheri`);
  await page.getByLabel('Owner’s name').fill(owner.name);
  await page.getByLabel('Owner’s phone number').fill(owner.phone);
  await page.getByRole('button', { name: 'Set up the business' }).click();

  await expect(page.getByText(`${business} is set up`)).toBeVisible();
  await expect(page.getByText(`Temporary PIN for ${owner.name}`)).toBeVisible();
  // The PIN is read out digit by digit for a screen reader ("PIN 4 0 2 …"); on screen it shows as two groups of three.
  const spoken = (await page.getByText(/^PIN( \d){6}$/).textContent()) ?? '';
  const pin = spoken.replace(/\D/g, '');
  expect(pin).toMatch(/^\d{6}$/);
  await expect(page.getByText(`${pin.slice(0, 3)} ${pin.slice(3)}`)).toBeVisible();
  await expect(page.getByText(`+91 ${owner.phone.slice(0, 5)} ${owner.phone.slice(5)}`)).toBeVisible();

  // Once: the business's own page doesn't show it, and coming back to the form shows a fresh form.
  await page.getByRole('link', { name: `Open ${business}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: business })).toBeVisible();
  await expect(page.getByText(owner.name).first()).toBeVisible();
  await expect(page.getByText(`${pin.slice(0, 3)} ${pin.slice(3)}`)).toHaveCount(0);
  await expect(page.getByText(/^PIN( \d){6}$/)).toHaveCount(0);
  await page.goto('/platform/businesses/new');
  await expect(page.getByText(/Temporary PIN for/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Set up the business' })).toBeVisible();

  // The owner signs in on the restaurant app with the temporary PIN, and must choose their own first.
  await context.clearCookies();
  await context.addCookies([{ name: 'kanjo_welcomed', value: '1', url: 'http://localhost:3210' }]);
  await page.goto('/login');
  await enterPin(page, owner.phone, pin, 'Owner');
  await expect(page).toHaveURL(/\/set-pin$/);
});
