import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCK_TIME,
  IST_OFFSET_MS,
  LOCK_TIMES,
  acceptsEntries,
  businessDateFor,
  canMove,
  ist,
  lockInstant,
  lockInstantFor,
  lockTimeLabel,
  routeEntry,
  type LockRule,
} from '../src';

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

describe('the outlet’s own day lock', () => {
  const at = (d: Date | null) =>
    d ? new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : 'by hand';
  it('offers every half hour from 6:30 am to 11:30 pm', () => {
    expect(LOCK_TIMES[0]).toBe('06:30');
    expect(LOCK_TIMES.at(-1)).toBe('23:30');
    expect(LOCK_TIMES).toHaveLength(35);
    expect(LOCK_TIMES).toContain(DEFAULT_LOCK_TIME);
  });
  it('with no rule, locks at 11:00 the next morning, as the policy default does', () => {
    expect(at(lockInstantFor('2026-12-06', []))).toBe('2026-12-07 11:00');
    expect(lockInstantFor('2026-12-06', [])!.getTime()).toBe(lockInstant('2026-12-06').getTime());
  });
  it('a change applies from its own day; earlier days keep theirs', () => {
    const rules: LockRule[] = [{ fromDate: '2026-12-07', auto: true, time: '09:30' }];
    expect(at(lockInstantFor('2026-12-07', rules))).toBe('2026-12-08 09:30');
    expect(at(lockInstantFor('2026-12-06', rules))).toBe('2026-12-07 11:00');
  });
  it('off means by hand, until it is turned on again', () => {
    const off: LockRule[] = [
      { fromDate: '2026-12-08', auto: true, time: '14:00' },
      { fromDate: '2026-12-10', auto: false, time: '14:00' },
    ];
    expect(at(lockInstantFor('2026-12-09', off))).toBe('2026-12-10 14:00');
    expect(at(lockInstantFor('2026-12-11', off))).toBe('by hand');
    const back = [...off, { fromDate: '2026-12-14', auto: true, time: '10:00' }];
    expect(at(lockInstantFor('2026-12-11', back))).toBe('2026-12-14 10:00');
    expect(at(lockInstantFor('2026-12-14', back))).toBe('2026-12-15 10:00');
  });
  it('reads a time the way the app writes clocks', () => {
    expect([lockTimeLabel('11:00'), lockTimeLabel('14:30'), lockTimeLabel('12:00'), lockTimeLabel('06:30')]).toEqual([
      '11:00 am',
      '2:30 pm',
      '12:00 pm',
      '6:30 am',
    ]);
  });
});
