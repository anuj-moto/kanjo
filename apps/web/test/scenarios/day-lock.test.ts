import { beforeAll, describe, expect, it } from 'vitest';
import { as } from '../support/next';
import { world, type World } from '../support/world';
import { plusDays, today, told } from '../support/views';
import { saveDayLock } from '@/app/(app)/outlet/actions';
import { lockTheDay, unlockTheDay } from '@/app/(app)/today/actions';
import { dayLock, dayStatus } from '@/server/books';

// The day lock: the owner or the GM picks when days lock by themselves, or turns that off and locks each by hand.
// A change starts with today, so it never reopens a locked day; the others are told.

let w: World;
beforeAll(() => {
  w = world('Day lock');
});
const status = (date: string) => dayStatus({ personId: w.people.owner.id }, w.outlet, date);
const india = (d: Date) => new Date(d.getTime() + 19_800_000).toISOString().slice(0, 16).replace('T', ' ');

describe('The day lock', () => {
  it('starts as automatic at 11:00 the next morning', async () => {
    expect(await dayLock(w.outlet)).toEqual({ auto: true, time: '11:00' });
    expect(india((await status(today())).lockAt!)).toBe(`${plusDays(today(), 1)} 11:00`);
  });

  it('only the owner or the GM sets it, to a time on the list', async () => {
    await as(w.people.accountant);
    expect(await saveDayLock(true, '09:30')).toEqual({
      ok: false,
      message: 'Only the owner or the GM sets the day lock.',
    });
    await as(w.people.receiver);
    expect((await saveDayLock(true, '09:30')).ok).toBe(false);
    await as(w.people.gm);
    expect(await saveDayLock(true, '09:15')).toEqual({ ok: false, message: 'Pick a lock time from the list.' });
    expect(await saveDayLock(true, '14:30')).toEqual({ ok: true });
    expect(await dayLock(w.outlet)).toEqual({ auto: true, time: '14:30' });
    expect(india((await status(today())).lockAt!)).toBe(`${plusDays(today(), 1)} 14:30`);
    expect(await told(w, 'owner', /lock by themselves at 2:30 pm/)).toBe(true);
    expect(await told(w, 'accountant', /lock by themselves at 2:30 pm/)).toBe(true);
  });

  it('a day that locked under the old time stays locked', async () => {
    const past = plusDays(today(), -3);
    expect((await status(past)).acceptsEntries).toBe(false);
    expect(india((await status(past)).lockAt!)).toBe(`${plusDays(past, 1)} 11:00`);
  });

  it('turned off, days stay open until the owner or the GM locks them', async () => {
    await as(w.people.owner);
    expect(await saveDayLock(false, '14:30')).toEqual({ ok: true });
    expect(await dayLock(w.outlet)).toEqual({ auto: false, time: '14:30' });
    const s = await status(today());
    expect(s).toMatchObject({ lockAt: null, acceptsEntries: true });
    // Today isn't closed, so it can't be locked yet; the accountant can't lock at all.
    expect(await lockTheDay(today())).toEqual({ ok: false, message: 'Close the day first, then lock it.' });
    await as(w.people.accountant);
    expect(await lockTheDay(today())).toEqual({ ok: false, message: 'Only the owner or the GM locks a day.' });
  });

  it('the owner unlocks a past day, the GM locks it again by hand, and it can’t be locked twice', async () => {
    const past = plusDays(today(), -3);
    await as(w.people.owner);
    expect(await unlockTheDay(past, 'Late bill from Vashi market')).toEqual({ ok: true });
    expect((await status(past)).acceptsEntries).toBe(true);
    await as(w.people.gm);
    expect(await lockTheDay(past)).toEqual({ ok: true });
    expect(await status(past)).toMatchObject({ state: 'locked', acceptsEntries: false, unlockedUntil: null });
    expect(await lockTheDay(past)).toEqual({ ok: false, message: 'This day is already locked.' });
    expect(await told(w, 'owner', /locked it/)).toBe(true);
  });

  it('the owner viewing as someone else changes nothing', async () => {
    await as(w.people.owner, { viewAs: w.people.gm });
    expect((await saveDayLock(true, '10:00')).ok).toBe(false);
    expect(await dayLock(w.outlet)).toEqual({ auto: false, time: '14:30' });
  });
});
