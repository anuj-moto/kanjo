import { describe, expect, it } from 'vitest';
import {
  COUNTRIES,
  DEFAULT_COUNTRY,
  countryOf,
  makePin,
  normalizePhone,
  pinProblem,
  prettyPhone,
  readPhone,
  splitPhone,
} from '../src';

describe('signing in with a phone number and a PIN', () => {
  it('reads an Indian number the same however it is typed', () => {
    for (const typed of ['098765 43210', '+91 98765-43210', '919876543210', '98765 43210', '0091 98765 43210'])
      expect(normalizePhone(typed)).toBe('+919876543210');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });
  it('uses the country picked beside the number', () => {
    expect(normalizePhone('024 123 4567', '233')).toBe('+233241234567'); // Ghana, trunk 0 dropped
    expect(normalizePhone('07946 123456', '44')).toBe('+447946123456'); // United Kingdom
    expect(normalizePhone('(212) 555-0142', '1')).toBe('+12125550142'); // United States
    expect(normalizePhone('050 123 4567', '971')).toBe('+971501234567'); // United Arab Emirates
    expect(normalizePhone('9123456789', '91')).toBe('+919123456789'); // India: a number that starts with 91 stays whole
    expect(normalizePhone('+44 7946 123456', '91')).toBe('+447946123456'); // a typed + wins over the picker
    expect(splitPhone('+919876543210')).toEqual({ iso: 'IN', national: '9876543210' });
    expect(splitPhone('+447946123456')).toEqual({ iso: 'GB', national: '7946123456' });
    expect(splitPhone('+18765550142')).toEqual({ iso: 'JM', national: '5550142' }); // the longest code wins
    expect(splitPhone(null)).toEqual({ iso: 'IN', national: '' });
  });
  it('starts with India: first in the list, the default, and what an unknown code falls back to', () => {
    expect(COUNTRIES[0]).toEqual({ iso: 'IN', name: 'India', dial: '91' });
    expect(DEFAULT_COUNTRY).toBe('IN');
    expect(countryOf('XX')).toEqual(COUNTRIES[0]);
    expect(countryOf('GB').dial).toBe('44');
  });
  it('refuses PINs that are easy to guess', () => {
    expect(pinProblem('4827')).toMatch(/6 digits/);
    expect(pinProblem('48a291')).toMatch(/digits only/);
    expect(pinProblem('777777')).toMatch(/repeated/);
    expect(pinProblem('123456')).toMatch(/straight run/);
    expect(pinProblem('987654')).toMatch(/straight run/);
    expect(pinProblem('121212')).toMatch(/pattern/);
    expect(pinProblem('482913')).toBeNull();
  });
  it('makes temporary PINs that pass its own rules', () => {
    for (let i = 0; i < 50; i++) expect(pinProblem(makePin())).toBeNull();
  });
});

describe('one rule for every phone field', () => {
  it('an Indian number is exactly 10 digits after +91, and a mobile starts with 6, 7, 8 or 9', () => {
    expect(readPhone('98765 43210')).toEqual({ ok: true, phone: '+919876543210' });
    expect(readPhone('98765 4321')).toEqual({
      ok: false,
      message: 'An Indian number has 10 digits after +91, like 98765 43210.',
    });
    expect(readPhone('+91 98765 432100', '91', 'any')).toEqual({
      ok: false,
      message: 'An Indian number has 10 digits after +91, like 98765 43210.',
    });
    expect(readPhone('58765 43210')).toEqual({
      ok: false,
      message: 'An Indian mobile number starts with 6, 7, 8 or 9, like 98765 43210.',
    });
  });
  it("an outlet's phone may be a landline (its STD code inside the ten digits); a mobile field refuses one", () => {
    expect(readPhone('022 2345 6789', '91', 'any')).toEqual({ ok: true, phone: '+912223456789' });
    expect(readPhone('022 2345 6789', '91', 'mobile')).toMatchObject({ ok: false });
  });
  it("says plainly when a number can't be read, and leaves numbers outside India as they were typed", () => {
    expect(readPhone('98200', '91', 'any')).toEqual({
      ok: false,
      message: 'The phone number looks wrong. Check the country code and the number.',
    });
    expect(readPhone('+44 20 7946 0958')).toEqual({ ok: true, phone: '+442079460958' });
  });
  it('shows a number the way people read it', () => {
    expect(prettyPhone('+919876543210')).toBe('+91 98765 43210');
    expect(prettyPhone('9876543210')).toBe('+91 98765 43210');
    expect(prettyPhone('+442079460958')).toBe('+44 207 946 0958');
    expect(prettyPhone('not a phone')).toBe('not a phone');
  });
});
