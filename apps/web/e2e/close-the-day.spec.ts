import { test, expect, signIn, toast } from './fixtures';
import { sqlText, world, type World } from '../test/support/world';
import { psql, TEST_SECRETS } from '../test/support/stack';
import { serviceRpc } from '../test/support/rest';
import { today } from '../server/dates';

// Closing the day on the GM's phone: the POS report, the card slip, the banking and a blind cash count, then the close;
// the owner hears about it. The figures are a night at an Indian restaurant: ₹1,65,000 gross with ₹3,850 each of CGST
// and SGST in it, ₹3,300 of discounts, and card, cash and UPI that add up to the ₹1,61,700 of bills.

let w: World;
test.beforeAll(() => {
  w = world('E2E close');
});

test('the GM closes the day step by step, and the owner is told', async ({ page, context }) => {
  await signIn(context, w.people.gm);
  await page.goto('/close');
  await expect(page.getByRole('heading', { level: 1, name: 'Close the day' })).toBeVisible();

  for (const [id, value] of [
    ['#pos-gross', '165000'],
    ['#pos-disc', '3300'],
    ['#pos-cgst', '3850'],
    ['#pos-sgst', '3850'],
    ['#pos-covers', '142'],
    ['#pos-bills', '58'],
    ['#pos-card', '52200'],
    ['#pos-cash', '31500'],
    ['#pos-upi', '78000'],
  ] as const)
    await page.locator(id).fill(value);
  await expect(page.getByText('Payments add up').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save the sales report' }).click();

  await page.locator('#slip').fill('52200');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(toast(page, 'Slip total saved')).toBeVisible();

  await page.locator('#bank-amount').fill('50000');
  await page.locator('#bank-ref').fill('HDFC-DEP-9');
  await page.getByRole('button', { name: 'Save the banking' }).click();
  await expect(toast(page, 'Banking saved')).toBeVisible();

  // The count is blind: the GM counts what's in the cash counter; here, exactly what the books will expect.
  const expected = await serviceRpc<number>('expected_cash', { p_outlet: w.outlet, p_date: today() });
  await page.locator('#count').fill(String(expected / 100));
  await page.getByRole('button', { name: 'Save count' }).click();
  await expect(toast(page, 'Count saved')).toBeVisible();

  await page.getByRole('button', { name: 'Close the day' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close the day' }).click();
  await expect(toast(page, 'Day closed')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Day closed' })).toBeVisible();

  await signIn(context, w.people.owner);
  await page.goto('/notifications');
  await expect(page.getByText(/closed/i).first()).toBeVisible();
});

test('a POS report that came by email is offered on Close the day; the GM uses it, checks it and saves it', async ({
  page,
  context,
}) => {
  const e = world('E2E close email');
  const tag = `POS E2E ${e.outlet.slice(0, 6).toUpperCase()}`;
  psql(`update public.outlets set pos_tag = ${sqlText(tag)} where id = ${sqlText(e.outlet)};`);
  const auth = `Basic ${Buffer.from(`${TEST_SECRETS.POSTMARK_INBOUND_USER}:${TEST_SECRETS.POSTMARK_INBOUND_PASSWORD}`).toString('base64')}`;
  const sent = await fetch('http://localhost:3210/api/inbound/pos', {
    method: 'POST',
    headers: { authorization: auth },
    body: JSON.stringify({
      From: TEST_SECRETS.POS_REPORT_SENDERS,
      Subject: "Manager's report",
      TextBody: [
        tag,
        'Gross Sales 1,65,000.00',
        'Discounts 3,300.00',
        'Card 52,200.00',
        'Cash 31,500.00',
        'UPI 78,000.00',
      ].join('\n'),
    }),
  });
  expect(await sent.text()).toBe('stored and filed');

  await signIn(context, e.people.gm);
  await page.goto('/close');
  await expect(page.getByText('The POS report came by email')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  // Read back in Indian grouping.
  await expect(page.locator('#pos-gross')).toHaveValue('1,65,000');
  // UPI has its own field now; bank transfers are apart from it.
  await expect(page.locator('#pos-upi')).toHaveValue('78,000');
  await expect(page.locator('#pos-transfer')).toHaveValue('');
  await expect(page.getByText('Payments add up').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save the sales report' }).click();
  await expect(toast(page, 'Sales report saved')).toBeVisible();
  await page.reload();
  await expect(page.getByText('The POS report came by email')).toHaveCount(0);
});
