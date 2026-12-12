import type { GlobalSetupContext } from 'vitest/node';
import { TEST_SECRETS, freshStack, stackEnv, waitForApi } from './stack';

declare module 'vitest' {
  export interface ProvidedContext {
    kanjoEnv: Record<string, string>;
  }
}

/** Once per run: a freshly reset test stack, and its keys handed to every test file. */
export default async function setup({ provide }: GlobalSetupContext) {
  freshStack();
  await waitForApi();
  provide('kanjoEnv', { ...stackEnv(), ...TEST_SECRETS, NODE_ENV: 'test' });
}
