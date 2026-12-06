import { env, list } from './env';
import { insertOnce } from './db';
import { PRODUCT_NAME } from './brand';
import { postMessage, shouldAcknowledge, type SlackMessageEvent } from './slack';

export async function acknowledgeSlackMessage(eventId: string, e: SlackMessageEvent): Promise<void> {
  if (!shouldAcknowledge(e, list('KI_TEST_CHANNELS'))) return;
  await insertOnce('connection_tests', { source: 'slack', note: `event ${eventId} in ${e.channel}` });
  await postMessage(env('SLACK_BOT_TOKEN'), e.channel!, `Received by ${PRODUCT_NAME} ✓ Connection test: Slack → server → database → reply. Stored as event ${eventId}.`, e.ts);
}

/** The scheduled check's time label, in India time (IST). */
export const istTime = (d = new Date()): string =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
