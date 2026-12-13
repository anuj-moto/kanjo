import { test, expect } from './fixtures';
import { world, type Person, type World } from '../test/support/world';

// Signing in on a phone: pick the account type, type the number, then the PIN; each type opens its own home.

let w: World;
test.beforeAll(() => {
  w = world('E2E sign-in');
});

async function signInWithPin(page: import('@playwright/test').Page, type: string, person: Person, pin = person.pin) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: 'kanjo_welcomed', value: '1', url: 'http://localhost:3210' }]);
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('kanjo-last-phone'));
  await page.reload();
  await page.getByRole('radio', { name: type }).click();
  await page.getByLabel('Phone number').fill(person.phone.slice(3)); // the ten-digit national number, India (+91) picked
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('PIN, 6 digits').fill(pin);
}

test('each account type signs in with its PIN and opens its own home', async ({ page }) => {
  for (const [type, person, home, heading] of [
    ['Owner', w.people.owner, '/today', /day, \d+ \w+$/],
    ['Accountant', w.people.accountant, '/ledgers', 'Trial balance'],
    ['Staff', w.people.receiver, '/home', null],
  ] as const) {
    await signInWithPin(page, type, person);
    await expect(page).toHaveURL(new RegExp(`${home}$`));
    if (heading) await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
});

test("an account type the person doesn't hold is refused in plain words", async ({ page }) => {
  await signInWithPin(page, 'Owner', w.people.receiver);
  await expect(page.getByText(/isn.t set up as Owner/)).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test('a wrong PIN is refused without saying whether the number exists', async ({ page }) => {
  await signInWithPin(
    page,
    'Accountant',
    w.people.accountant,
    w.people.accountant.pin === '000000' ? '111111' : '000000',
  );
  await expect(page.getByText('That phone number or PIN is wrong.')).toBeVisible();
});
