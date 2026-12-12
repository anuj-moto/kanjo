import { test, expect, hydrated, scriptClaude, signIn } from './fixtures';
import type { Page } from '@playwright/test';
import { psql } from '../test/support/stack';
import { sqlText, world, type World } from '../test/support/world';
import { billReading } from '../test/support/fake-claude';
import { pngBytes } from '../test/support/photos';
import { calendarDate } from '../server/dates';

// From the delivery to the payment: the receiver photographs the bill and the goods, types the total from the paper,
// and Claude's reading fills in the rest; a price that rose waits for the GM, who clears it; the day before the bills
// fall due the owner is shown them on opening the app, and pays.

let w: World;
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  w = world('E2E bills');
  // This supplier wants paying the day after delivery, so today's bills fall due tomorrow.
  psql(`update public.suppliers set payment_terms_days = 1 where id = ${sqlText(w.suppliers.veg)};`);
});

async function receive(page: Page, invoice: string, price: number) {
  const total = String(10 * price);
  const reading = billReading({
    supplier: w.supplierNames.veg,
    invoice,
    date: calendarDate(),
    total,
    lines: [{ item: 'Tomatoes', qty: '10', price: String(price), amount: total }],
  });
  await scriptClaude('bill', reading, reading);
  await page.goto('/receive');
  // The camera inputs answer only once the page is live. While the page streams in, React holds a copy of it in a hidden
  // node outside <main> for a moment, so the inputs are looked up inside <main>, where the receiver sees them.
  await hydrated(page, 'main input[name=billPhoto]');
  const screen = page.locator('main');
  const kept = screen.getByText('Kept', { exact: true });
  await screen
    .getByLabel('Take the bill photo')
    .setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: pngBytes() });
  await expect(kept).toHaveCount(1);
  await screen
    .getByLabel('Take the goods photo')
    .setInputFiles({ name: 'goods.png', mimeType: 'image/png', buffer: pngBytes() });
  await expect(kept).toHaveCount(2);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#typedTotal').fill(total);
  await page.getByRole('button', { name: 'Continue' }).click();
  // Claude's reading matched the supplier, so the next step is the details, already filled in.
  await expect(page.locator('#invoiceNo')).toHaveValue(invoice);
  await page.getByRole('radio', { name: /Credit/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Line 1 item')).toHaveValue('Tomatoes');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Post bill' }).click();
}

test('the receiver photographs a bill, Claude reads it, and it posts', async ({ page, context }) => {
  await signIn(context, w.people.receiver);
  await receive(page, 'IFV-1001', 1200);
  await expect(page.getByRole('heading', { name: 'Bill posted' })).toBeVisible();
});

test('a bill whose price rose waits for the GM, who marks it correct with a reason', async ({ page, context }) => {
  await signIn(context, w.people.receiver);
  await receive(page, 'IFV-1002', 1350);
  await expect(page.getByRole('heading', { name: /With the GM/ })).toBeVisible();

  await signIn(context, w.people.gm);
  await page.goto('/exceptions');
  await page
    .getByRole('link', { name: new RegExp(w.supplierNames.veg) })
    .first()
    .click();
  await page.getByRole('button', { name: 'Mark correct', exact: true }).click();
  await page.getByLabel('Note (needed)').fill('Tomatoes are scarce this week');
  await page.getByRole('button', { name: 'Mark correct and post' }).click();
  await expect(page.getByText('Posted').first()).toBeVisible();
});

test('the day before the bills fall due, the owner is shown them on opening the app, and pays them', async ({
  page,
  context,
}) => {
  await signIn(context, w.people.owner);
  await page.goto('/today');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText(w.supplierNames.veg).first()).toBeVisible({ timeout: 15_000 });
  await sheet.getByRole('link', { name: 'Pay now' }).click();
  await expect(page).toHaveURL(/\/payments$/);

  await page.getByRole('button', { name: 'Pay', exact: true }).first().click();
  const pay = page.getByRole('dialog', { name: `Pay ${w.supplierNames.veg}` });
  for (const box of await pay.getByRole('checkbox').all()) if (!(await box.isChecked())) await box.click();
  await pay.locator('#pay-ref').fill('UTR 4021 8834 7781');
  await pay.getByRole('button', { name: /^Pay ₹25,500/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment sent' })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // Nothing is due any more: Today opens without the sheet, and without a payments-due card.
  await page.goto('/today');
  await page.waitForTimeout(1500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Payments due')).toHaveCount(0);
});
