import { test, expect, scriptClaude, signIn, toast } from './fixtures';
import { world, type World } from '../test/support/world';
import { serviceSelect } from '../test/support/rest';

// From the kitchen to the door: the head chef types what the kitchen needs and Claude sorts it by supplier; the GM
// approves it and marks it sent; the receiver then sees the delivery coming today.

let w: World;
test.beforeAll(() => {
  w = world('E2E ordering');
});

test("the chef's message becomes an order, the GM approves and sends it, and the receiver expects it", async ({
  page,
  context,
}) => {
  await scriptClaude('order', {
    groups: [
      {
        supplier_name: w.supplierNames.veg,
        items: [
          { item: 'Tomatoes', qty: '20', status: 'read' },
          { item: 'Onions', qty: '5', status: 'read' },
        ],
      },
    ],
  });

  await signIn(context, w.people.chef);
  await page.goto('/order');
  await page.getByRole('radio', { name: /^Today/ }).click(); // orders default to tomorrow; this one is wanted today
  await page.getByLabel('What does the kitchen need?').fill(`${w.supplierNames.veg}: tomatoes 20, onions 5`);
  await page.getByRole('button', { name: 'Sort by supplier' }).click();
  await expect(page.getByRole('combobox', { name: 'Supplier 1' })).toContainText(w.supplierNames.veg);
  await page.getByRole('button', { name: 'Send to the GM' }).click();
  await expect(page.getByRole('heading', { name: 'Order sent' })).toBeVisible();

  const [order] = await serviceSelect<{ id: number }>(
    `orders?select=id&outlet_id=eq.${w.outlet}&order=id.desc&limit=1`,
  );
  await signIn(context, w.people.gm);
  await page.goto('/today');
  await expect(page.getByText(/order/i).first()).toBeVisible(); // it waits for the GM on Today
  await page.goto(`/orders/${order!.id}`);
  await expect(page.getByText('Tomatoes').first()).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page).toHaveURL(/\/orders$/); // back to the list once decided, where it's now among today's deliveries
  await expect(page.getByText(w.supplierNames.veg).first()).toBeVisible();
  await page.goto(`/orders/${order!.id}`);
  await page.getByRole('button', { name: 'Mark as sent to the supplier' }).click();
  await page.getByRole('button', { name: 'Mark as sent', exact: true }).click();
  await expect(toast(page, 'Marked as sent')).toBeVisible();

  await signIn(context, w.people.receiver);
  await page.goto('/home');
  await expect(page.getByText(w.supplierNames.veg).first()).toBeVisible();
  await expect(page.getByText('No deliveries expected today.')).toHaveCount(0);
});
