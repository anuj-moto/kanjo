import { describe, expect, it } from 'vitest';
import { acceptsEntries, businessDateFor, canMove, ist, lockInstant, routeEntry } from '../src';

describe('business days (India Standard Time)', () => {
  it('reads a wall-clock time as UTC+05:30', () => {
    expect(ist('2026-10-27T06:00').toISOString()).toBe('2026-10-27T00:30:00.000Z');
    expect(ist('2026-10-27 06:00').toISOString()).toBe('2026-10-27T00:30:00.000Z');
  });
  it('a 01:30 entry still belongs to the night before; 06:00 starts a new day', () => {
    expect(businessDateFor(ist('2026-10-27T01:30'))).toBe('2026-10-26');
    expect(businessDateFor(ist('2026-10-27T05:59'))).toBe('2026-10-26');
    expect(businessDateFor(ist('2026-10-27T06:00'))).toBe('2026-10-27');
  });
  it('around midnight India time the day has not turned yet', () => {
    expect(businessDateFor(ist('2026-10-26T23:59'))).toBe('2026-10-26');
    expect(businessDateFor(ist('2026-10-27T00:00'))).toBe('2026-10-26');
  });
  it('a day locks at 11:00 IST the next morning (05:30 UTC)', () => {
    expect(lockInstant('2026-10-26').toISOString()).toBe('2026-10-27T05:30:00.000Z');
  });
  it('a late bill at 10:20 goes to its own day; at 11:30 it goes to today, linked back', () => {
    expect(routeEntry('2026-10-26', ist('2026-10-27T10:20'))).toEqual({ postTo: '2026-10-26' });
    expect(routeEntry('2026-10-26', ist('2026-10-27T11:30'))).toEqual({ postTo: '2026-10-27', linkedTo: '2026-10-26' });
  });
  it('only a logged unlock by the owner reopens a locked day, and only until it expires', () => {
    const until = ist('2026-10-27T12:30');
    expect(acceptsEntries('2026-10-26', ist('2026-10-27T11:30'))).toBe(false);
    expect(acceptsEntries('2026-10-26', ist('2026-10-27T11:30'), { unlockedUntil: until })).toBe(true);
    expect(acceptsEntries('2026-10-26', ist('2026-10-27T12:31'), { unlockedUntil: until })).toBe(false);
    expect(acceptsEntries('2026-10-27', ist('2026-10-27T09:00'), { state: 'final' })).toBe(false);
  });
  it('a day only moves forward', () => {
    expect(canMove('open', 'shift_closed')).toBe(true);
    expect(canMove('locked', 'open')).toBe(false);
  });
});
