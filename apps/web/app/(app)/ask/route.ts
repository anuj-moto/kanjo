import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { insert, select } from '@/server/db';
import { askEnabled, askKanjo, claudeTurn, type AskEvent } from '@/server/ask/run';
import { PROMPT_VERSION } from '@/server/ask/prompt';
import { getViewer, has, ownedOutlets, today } from '@/server/session';
import { plainName } from '@/components/kanjo/format';
import { ASSISTANT_NAME, PRODUCT_NAME } from '@/lib/brand';

export const runtime = 'nodejs';
export const maxDuration = 120; // a question that needs several lookups takes a few rounds with Claude

const Body = z.object({
  question: z.string().trim().min(1).max(1000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000) })).max(12),
});
const PER_HOUR = 60;

const refuse = (status: number, message: string) =>
  Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Ask Kanjō: the owner asks about their books and the answer streams back, one JSON event per line. Only the owner, signed in as
 * themselves (never while viewing as someone), only from the app's own pages, and only about outlets they own. Claude is
 * called from here with the server's key; the browser never talks to Anthropic. Each question goes in the audit log.
 */
export async function POST(req: Request) {
  const v = await getViewer();
  if (!v?.outlet || v.readOnly || !has(v, 'owner')) return refuse(403, `${ASSISTANT_NAME} is for the owner.`);
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== req.headers.get('host'))
    return refuse(403, `${ASSISTANT_NAME} answers only inside ${PRODUCT_NAME}.`);
  if (!askEnabled())
    return refuse(503, `${ASSISTANT_NAME} isn’t switched on yet: the Claude key isn’t set on the server.`);

  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return refuse(400, 'Type a question of up to 1,000 characters.');
  const { question, history } = body.data;
  if (history.some((h, i) => h.role !== (i % 2 ? 'assistant' : 'user')))
    return refuse(400, 'Start a new chat and ask again.');

  const outlets = await ownedOutlets(v);
  const outlet = outlets.find((o) => o.id === v.outlet!.id);
  if (!outlet) return refuse(403, `${ASSISTANT_NAME} answers about outlets you own.`);

  const since = new Date(Date.now() - 3_600_000).toISOString();
  const recent = await select<{ id: number }>(
    'service',
    `audit_log?select=id&actor=eq.${v.signedIn.id}&action=eq.ask&at=gte.${since}&limit=${PER_HOUR}`,
  );
  if (recent.length >= PER_HOUR)
    return refuse(429, `That’s ${PER_HOUR} questions this hour. Ask again a little later.`);
  await insert('service', 'audit_log', {
    actor: v.signedIn.id,
    action: 'ask',
    detail: { outlet: outlet.id, question: question.slice(0, 300), prompt: PROMPT_VERSION },
  });

  const enc = new TextEncoder();
  const stop = new AbortController();
  req.signal.addEventListener('abort', () => stop.abort());
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const emit = (e: AskEvent) => {
        try {
          c.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
        } catch {
          /* the reader has gone */
        }
      };
      try {
        await askKanjo({
          ctx: { me: v.signedIn.id, outlet, outlets, today: today(), business: v.business?.name },
          name: plainName(v.signedIn.display_name),
          history,
          question,
          turn: claudeTurn,
          emit,
          signal: stop.signal,
        });
        emit({ type: 'done' });
      } catch (e) {
        if (!stop.signal.aborted) emit({ type: 'error', message: explain(e) });
      } finally {
        try {
          c.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}

/** What the owner reads when an answer can't be had, without the details of why. */
function explain(e: unknown): string {
  if (e instanceof Anthropic.RateLimitError) return `${ASSISTANT_NAME} is busy right now. Try again in a minute.`;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return 'The Claude key on the server isn’t working. It needs checking.';
  if (e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Claude. Check the connection and try again.';
  console.error('ask failed', e);
  return `${ASSISTANT_NAME} couldn’t answer just now. Try again.`;
}
