import { vi } from 'vitest';
import type { Person } from './world';
import { sessionCookie, viewAsCookie } from './world';

// Stand-ins for the few Next.js pieces the server actions and route handlers lean on, so a scenario can call the exact
// function a button calls: the cookies are the acting person's, a redirect throws as Next's does, and work queued with
// after() runs straight away (await settle() for it).

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), pending: [] as Promise<unknown>[] }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    getAll: () => [...state.jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => state.jar.has(name),
    set: (name: string | { name: string; value: string }, value?: string) => {
      if (typeof name === 'object') state.jar.set(name.name, name.value);
      else state.jar.set(name, value ?? '');
    },
    delete: (name: string) => state.jar.delete(name),
  }),
  headers: async () => new Headers({ host: 'localhost:3000' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT ${url}`), { url });
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  // As Next's: a redirect or a not-found thrown inside a try is thrown on; anything else is left to the catch.
  unstable_rethrow: (e: unknown) => {
    if (e instanceof Error && /^NEXT_(REDIRECT|NOT_FOUND)/.test(e.message)) throw e;
  },
}));
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (task: unknown) => {
    state.pending.push(Promise.resolve().then(() => (typeof task === 'function' ? task() : task)));
  },
}));

/** Acts as this person from now on: their signed session cookie, optionally an outlet picked and someone viewed as. */
export async function as(person: Person, o: { outlet?: string; viewAs?: Person } = {}) {
  state.jar.clear();
  state.jar.set('kanjo_session', await sessionCookie(person.id));
  if (o.outlet) state.jar.set('kanjo_outlet', o.outlet);
  if (o.viewAs) state.jar.set('kanjo_view_as', await viewAsCookie(o.viewAs.id));
}

export function signedOut() {
  state.jar.clear();
}
export const cookieJar = () => state.jar;

/** Waits for everything queued with after(). */
export async function settle() {
  while (state.pending.length) await Promise.allSettled(state.pending.splice(0));
}

/** What a redirect inside an action pointed at, or null when it returned normally. */
export async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (e) {
    if (e instanceof Error && 'url' in e) return String((e as { url: string }).url);
    throw e;
  }
}
