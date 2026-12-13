import { test, expect, signIn, toast } from './fixtures';
import type { Page } from '@playwright/test';
import { makePin } from '@kanjo/core';
import { world, type World } from '../test/support/world';
import { plain } from '../test/support/names';

// The owner's admin on their phone: they add a receiver by her Indian mobile number and give her a temporary PIN; she
// signs in with it and must choose her own; and when the owner looks at the app as the GM, they see the GM's screens
// with nothing they can change.

let w: World;
test.beforeAll(() => {
  w = world('E2E admin');
});

/** Her ten-digit mobile number as typed, with India (+91) picked. */
const phone = `9022${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;

async function signInWithPin(page: Page, type: string, pin: string) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: 'kanjo_welcomed', value: '1', url: 'http://localhost:3210' }]);
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('kanjo-last-phone'));
  await page.reload();
  await page.getByRole('radio', { name: type }).click();
  await page.getByLabel('Phone number').fill(phone);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('PIN, 6 digits').fill(pin);
}

test('the owner adds a receiver and sets a temporary PIN; she signs in with it and chooses her own', async ({
  page,
  context,
}) => {
  await signIn(context, w.people.owner);
  await page.goto('/people');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add a person' });
  await form.locator('#p-name').fill('Meena');
  await form.getByLabel('Phone number').fill(phone);
  await form.getByRole('button', { name: 'Add Meena' }).click();
  await expect(toast(page, 'Meena added')).toBeVisible();

  await page.getByRole('link', { name: /Meena/ }).click();
  await page.getByRole('button', { name: 'Make one' }).click();
  const temporary = await page.locator('#temp-pin').inputValue();
  expect(temporary).toMatch(/^\d{6}$/);
  await page.getByRole('button', { name: 'Set the temporary PIN' }).click();
  await expect(page.getByText(`Give Meena the PIN ${temporary} in person`, { exact: false })).toBeVisible();

  await signInWithPin(page, 'Staff', temporary);
  await expect(page).toHaveURL(/\/set-pin$/);
  const own = makePin();
  await page.getByLabel('New PIN, 6 digits').fill(own);
  await page.getByLabel('The same PIN again').fill(own);
  await page.getByRole('button', { name: 'Save my PIN' }).click();
  await expect(page).toHaveURL(/\/home$/);

  // The temporary PIN no longer works; her own does.
  await signInWithPin(page, 'Staff', temporary);
  await expect(page.getByText('That phone number or PIN is wrong.')).toBeVisible();
  await signInWithPin(page, 'Staff', own);
  await expect(page).toHaveURL(/\/home$/);
});

test('viewing the app as the GM shows the GM’s screens, read only, until the owner stops', async ({
  page,
  context,
}) => {
  await signIn(context, w.people.owner);
  await page.goto('/view-as');
  await page.getByRole('button', { name: w.people.gm.name }).click();
  // The list shows her full name; the banner names her without the role in brackets ("Kavita (GM)" → "Kavita").
  await expect(page.getByText(`Viewing as ${plain(w.people.gm)}. Read only.`)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Exceptions' })).toBeVisible();
  await page.goto('/order');
  await expect(page.getByText('You are viewing as someone else, so ordering is switched off.')).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText(/Viewing as/)).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Approvals' })).toBeVisible();
});
