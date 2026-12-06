import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

// The same '@/' paths the app uses (tsconfig.json), so tests import modules exactly as the screens do.
// The scenarios (vitest.scenarios.config.ts) and browser journeys (playwright.config.ts) need the test stack, so they run apart.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: { exclude: [...configDefaults.exclude, 'test/scenarios/**', 'e2e/**'] },
});
