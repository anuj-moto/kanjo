import { test, expect, signIn, toast } from './fixtures';
import { world, type World } from '../test/support/world';

// The owner's two ways of getting at the numbers: Ask Kanjō, which answers from their books in plain words (the fake
// Claude looks up what's waiting with Kanjō's own tool), and the Insights export, which hands them an Excel or PDF file.

let w: World;
test.beforeAll(() => {
  w = world('E2E ask');
});

test("the owner asks Kanjō what's waiting and the answer, from their own books, appears in the panel", async ({
  page,
  context,
}) => {
  await signIn(context, w.people.owner);
  await page.goto('/today');
  await page.getByRole('button', { name: 'Ask Kanjō' }).first().click();
  await page.locator('#ask-kanjo').fill('Anything waiting for me?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText(/Here is what the books say/)).toBeVisible({ timeout: 20_000 });
});

test("only the owner has Ask Kanjō: the GM's header has no Ask Kanjō button", async ({ page, context }) => {
  await signIn(context, w.people.gm);
  await page.goto('/today');
  await expect(page.getByRole('button', { name: 'Ask Kanjō' })).toHaveCount(0);
});

for (const [format, label, type] of [
  ['Excel', 'Excel file', 'spreadsheetml'],
  ['PDF', 'PDF', 'pdf'],
] as const) {
  test(`the owner exports the Insights summary as ${format}`, async ({ page, context }) => {
    await signIn(context, w.people.owner);
    await page.goto('/insights');
    await page.getByRole('button', { name: 'Export' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export' });
    await dialog.getByRole('radio', { name: format }).click();
    const response = page.waitForResponse((r) => r.url().includes('/insights/export?'));
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: `Download ${label}` }).click();
    expect((await response).headers()['content-type']).toContain(type);
    expect((await download).suggestedFilename()).toMatch(format === 'PDF' ? /\.pdf$/ : /\.xlsx$/);
    await expect(toast(page, /Exported/)).toBeVisible();
  });
}
