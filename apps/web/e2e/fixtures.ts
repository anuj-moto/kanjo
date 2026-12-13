import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { sessionCookie, viewAsCookie, type Person } from '../test/support/world';
import { BASE_URL, FAKE_CLAUDE_PORT } from '../playwright.config';

// What every journey shares: any console error or uncaught exception fails it, and helpers to sign people in and
// check the page fits the screen.

export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') problems.push(m.text());
      });
      page.on('pageerror', (e) => problems.push(e.message));
      await use(problems);
      expect(problems, 'console errors or uncaught exceptions on the page').toEqual([]);
      // And the screen the journey ended on fits: nothing pushes the page sideways.
      if (!page.isClosed() && page.url().startsWith('http')) await fitsTheScreen(page);
    },
    { auto: true },
  ],
});
export { expect };

/** Signs this person in on this browser, as the app's own cookie would after a PIN sign-in; past the welcome slides. */
export async function signIn(context: BrowserContext, person: Person, o: { outlet?: string; viewAs?: Person } = {}) {
  await context.clearCookies();
  const cookies = [
    { name: 'kanjo_session', value: await sessionCookie(person.id) },
    { name: 'kanjo_welcomed', value: '1' },
    ...(o.outlet ? [{ name: 'kanjo_outlet', value: o.outlet }] : []),
    ...(o.viewAs ? [{ name: 'kanjo_view_as', value: await viewAsCookie(o.viewAs.id) }] : []),
  ];
  await context.addCookies(cookies.map((c) => ({ ...c, url: BASE_URL })));
}

/** Nothing on the page sticks out sideways. */
export async function fitsTheScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

/** Queues what the fake Claude says next, for calls of one kind. */
export async function scriptClaude(kind: 'ask' | 'bill' | 'order' | 'cost', ...replies: unknown[]) {
  const res = await fetch(`http://127.0.0.1:${FAKE_CLAUDE_PORT}/__script`, {
    method: 'POST',
    body: JSON.stringify({ kind, replies }),
  });
  expect(res.status).toBe(204);
}

/** A sonner toast with this text. */
export const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

/** Waits until React has hydrated this element, so a file set on an input reaches its change handler. */
export async function hydrated(page: Page, selector: string) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps'));
  }, selector);
}
