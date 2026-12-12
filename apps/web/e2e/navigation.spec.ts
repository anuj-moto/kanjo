import { test, expect, fitsTheScreen, signIn } from './fixtures';
import { world, type RoleKey, type World } from '../test/support/world';

// Getting around: each role sees its own screens grouped by what they're for (the sidebar on a wide screen, the tabs
// and More on a phone), every home fits the screen, and a screen that isn't theirs sends them home.

let w: World;
test.beforeAll(() => {
  w = world('E2E navigation');
});

const HOMES: [RoleKey, string, string[]][] = [
  ['owner', '/today', ['Day to day', 'Money', 'Books and reports', 'Team and settings']],
  ['gm', '/today', ['Day to day', 'Money', 'Books and reports', 'Team and settings']],
  ['accountant', '/ledgers', ['Books and reports', 'Money', 'Day to day', 'Team and settings']],
  ['receiver', '/home', []],
];

for (const [role, home, groups] of HOMES) {
  test(`${role}: home opens, fits the screen, and the screens are grouped by what they're for`, async ({
    page,
    context,
  }, info) => {
    await signIn(context, w.people[role]);
    await page.goto('/');
    await expect(page).toHaveURL(new RegExp(`${home}$`));
    await fitsTheScreen(page);
    if (!groups.length) return;
    if (info.project.name === 'desktop') {
      const labels = page.locator('[data-sidebar=group-label]');
      await expect(labels).toHaveText(groups);
    } else {
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click();
      const sheet = page.getByRole('dialog', { name: 'More' });
      await expect(sheet.locator('h3')).toHaveText(groups);
    }
  });
}

test('a screen that belongs to someone else sends them to their own home', async ({ page, context }) => {
  for (const [role, path, home] of [
    ['gm', '/insights', '/today'],
    ['receiver', '/payments', '/home'],
    ['accountant', '/people', '/ledgers'],
    ['chef', '/close', '/home'],
  ] as const) {
    await signIn(context, w.people[role]);
    await page.goto(path);
    await expect(page, `${role} opening ${path}`).toHaveURL(new RegExp(`${home}$`));
  }
});

test('signed out, every screen sends you to sign in', async ({ page, context }) => {
  await context.clearCookies();
  for (const path of ['/today', '/payments', '/ledgers', '/home']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});
