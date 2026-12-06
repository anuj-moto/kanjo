import { describe, expect, it } from 'vitest';
import { basicAuthOk, bearerOk, senderAllowed } from '../lib/inbound';
import { sha256Hex } from '../lib/crypto';

describe('POS email and scheduled jobs', () => {
  it('takes the POS email only with the right password and from an allowed sender', () => {
    const header = 'Basic ' + btoa('postmark:s3cret');
    expect(basicAuthOk(header, 'postmark', 's3cret')).toBe(true);
    expect(basicAuthOk(header, 'postmark', 'wrong')).toBe(false);
    expect(basicAuthOk(null, 'postmark', 's3cret')).toBe(false);
    expect(senderAllowed('POS Reports <reports@pos-vendor.com>', ['reports@pos-vendor.com'])).toBe(true);
    expect(senderAllowed('someone@gmail.com', ['reports@pos-vendor.com'])).toBe(false);
  });
  it('runs a scheduled job only with the secret Vercel sends', () => {
    expect(bearerOk('Bearer abc', 'abc')).toBe(true);
    expect(bearerOk('Bearer abd', 'abc')).toBe(false);
    expect(bearerOk(null, 'abc')).toBe(false);
  });
  it('fingerprints an email so the same report is stored once', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
