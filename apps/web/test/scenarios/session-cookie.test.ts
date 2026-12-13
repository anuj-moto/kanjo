import { beforeAll, describe, expect, it } from 'vitest';
import { as, cookieJar, signedOut } from '../support/next';
import { viewAsCookie, world, type World } from '../support/world';
import { serviceSelect } from '../support/rest';
import { sign } from '@/lib/signed-cookie';
import { getViewer } from '@/server/session';

// The restaurant session cookie is exactly `<person id>:<session version>`, the version a whole number from 1, signed.
// Other signed cookie values (the view-as cookie's bare person id, the console's `platform:...`) and every malformed
// shape are no session, even when their signature is right.

let w: World;
beforeAll(() => {
  w = world('Session cookie');
});

/** Whether a request carrying this `kanjo_session` value is signed in as the owner. */
async function signedInWith(cookie: string): Promise<boolean> {
  signedOut();
  cookieJar().set('kanjo_session', cookie);
  return (await getViewer())?.signedIn.id === w.people.owner.id;
}

describe('The session cookie', () => {
  it('a normal sign-in works', async () => {
    await as(w.people.owner);
    expect((await getViewer())?.signedIn.id).toBe(w.people.owner.id);
  });

  it("the view-as cookie's value (a bare signed person id) is not a session", async () => {
    expect(await signedInWith(await viewAsCookie(w.people.owner.id))).toBe(false);
    expect(await signedInWith(await viewAsCookie(w.people.gm.id))).toBe(false);
  });

  it('a console cookie value is not a session', async () => {
    const [p] = await serviceSelect<{ session_version: number }>(
      `people?select=session_version&id=eq.${w.people.owner.id}`,
    );
    expect(
      await signedInWith(
        await sign(`platform:${w.people.owner.id}:${p!.session_version}:${Math.floor(Date.now() / 1000)}`),
      ),
    ).toBe(false);
  });

  it('a signed value that is not exactly <id>:<version from 1> is not a session', async () => {
    const id = w.people.owner.id;
    // Only :01 and :1:2 pin the cookie's pattern: :0, :-1 and :1.5 never equal a stored version (1 or more), so the
    // version check would refuse them even if the pattern let them through.
    for (const bad of [`${id}:0`, `${id}:-1`, `${id}:01`, `${id}:1.5`, `${id}:1:2`]) {
      expect(await signedInWith(await sign(bad)), bad).toBe(false);
    }
  });

  it('a properly signed <id>:<stored version> signs in', async () => {
    const [p] = await serviceSelect<{ session_version: number }>(
      `people?select=session_version&id=eq.${w.people.owner.id}`,
    );
    expect(await signedInWith(await sign(`${w.people.owner.id}:${p!.session_version}`))).toBe(true);
  });
});
