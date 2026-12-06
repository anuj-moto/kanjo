import { after } from 'next/server';

// After the app changes something, any alerts it raised go out to Slack in the background, once the person has their
// answer. One send per request, however many writes it made; outside a request (scripts, tests without a server) it
// does nothing, and the 7:00 job sends anything left over.

let queued = false;

export function afterWrite() {
  if (queued || !process.env.SLACK_BOT_TOKEN?.trim()) return;
  try {
    after(async () => {
      queued = false;
      try { await (await import('./slack')).sendOutbox(); } catch (e) { console.error('Slack send failed', e); }
    });
    queued = true;
  } catch { /* not inside a request */ }
}
