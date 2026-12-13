import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier/flat';

// One config for the whole repo: the Next.js app in apps/web and the shared packages. Prettier owns formatting, so
// eslint-config-prettier switches off every rule that would argue with it.
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    settings: {
      next: { rootDir: 'apps/web/' },
      react: { version: 'detect' },
    },
    rules: {
      // A name starting with _ is kept on purpose: a skipped argument, or a field taken out of an object.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // These rules prepare code for the React Compiler, which the app does not use. They stay visible as warnings,
      // to be cleared as the components they name are next changed.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
    },
  },
  {
    // Tests, the seed and the simulation drive the app from outside, where loose types for fixtures are fine.
    files: ['apps/web/test/**', 'apps/web/e2e/**', 'apps/web/seed/**', '**/*.test.ts', '**/*.test.tsx'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  prettier,
  globalIgnores([
    '**/node_modules/**',
    '**/.next/**',
    '**/out/**',
    '**/build/**',
    '**/coverage/**',
    '**/next-env.d.ts',
    'apps/web/test-results/**',
    'apps/web/playwright-report/**',
    'apps/web/test/sim/out/**',
    'apps/web/test/sim/out-*/**',
    'supabase/**',
  ]),
]);
