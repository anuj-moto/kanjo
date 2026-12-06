import { describe, expect, it } from 'vitest';
import { parseEnvelope, shouldAcknowledge, verifySlackRequest } from '../lib/slack';
import { basicAuthOk, bearerOk, senderAllowed } from '../lib/inbound';
import { sha256Hex } from '../lib/crypto';

const SECRET = 'ki-test-signing-secret';
const TS = '1793000000';
const BODY = '{"type":"event_callback","event_id":"Ev0TEST","event":{"type":"message","user":"U_RECV","channel":"C_RECV","ts":"1793000000.0001","text":"test"}}';
const SIG = 'v0=2adc1cffc580121db4412a6499089a8acaff4390da51334392768d544c241b3f'; // computed independently with OpenSSL when this file was written
const NOW = 1793000060;

describe('Slack request check', () => {
  it('accepts a genuine Slack request (signature computed independently with OpenSSL)', async () => {
    expect(await verifySlackRequest({ signingSecret: SECRET, timestamp: TS, signature: SIG, rawBody: BODY, nowSeconds: NOW })).toEqual({ ok: true });
  });
  it('refuses a changed body, a wrong secret, a replay older than 5 minutes, or missing headers', async () => {
    expect((await verifySlackRequest({ signingSecret: SECRET, timestamp: TS, signature: SIG, rawBody: BODY.replace('test', 'pay'), nowSeconds: NOW })).ok).toBe(false);
    expect((await verifySlackRequest({ signingSecret: 'other', timestamp: TS, signature: SIG, rawBody: BODY, nowSeconds: NOW })).ok).toBe(false);
    expect(await verifySlackRequest({ signingSecret: SECRET, timestamp: TS, signature: SIG, rawBody: BODY, nowSeconds: NOW + 600 })).toEqual({ ok: false, reason: 'request too old (possible replay)' });
    expect((await verifySlackRequest({ signingSecret: SECRET, timestamp: null, signature: SIG, rawBody: BODY })).ok).toBe(false);
  });
  it("answers Slack's address check and recognises events by id", () => {
    expect(parseEnvelope('{"type":"url_verification","challenge":"abc"}')).toEqual({ kind: 'challenge', challenge: 'abc' });
    const e = parseEnvelope(BODY);
    expect(e.kind === 'event' && e.eventId).toBe('Ev0TEST');
    expect(parseEnvelope('not json').kind).toBe('ignore');
  });
  it('replies only to people in the test channels or a DM, never to bots or edits', () => {
    const msg = { type: 'message', user: 'U_RECV', channel: 'C_RECV', ts: '1.1' };
    expect(shouldAcknowledge(msg, ['C_RECV'])).toBe(true);
    expect(shouldAcknowledge({ ...msg, channel: 'C_OTHER' }, ['C_RECV'])).toBe(false);
    expect(shouldAcknowledge({ ...msg, channel: 'D1', channel_type: 'im' }, [])).toBe(true);
    expect(shouldAcknowledge({ ...msg, bot_id: 'B1' }, ['C_RECV'])).toBe(false);
    expect(shouldAcknowledge({ ...msg, subtype: 'message_changed' }, ['C_RECV'])).toBe(false);
  });
});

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
