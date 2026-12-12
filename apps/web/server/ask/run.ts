import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages';
import { situation, STANDING } from './prompt';
import { runTool, sourceFor, TOOL_STATUS, toolDefinitions, type AskContext, type ToolName } from './tools';

type Params = BetaMessageStreamParams;
type Message = Anthropic.Beta.Messages.BetaMessage;

/** What the screen hears while an answer comes: a step being taken, words of the answer, and the end. */
export type AskEvent =
  | { type: 'status'; text: string }
  | { type: 'text'; text: string }
  | { type: 'reset' } // the words so far were said on the way to a lookup, not the answer; clear them
  | { type: 'source'; label: string; href: string } // the entries a lookup read, linked under the answer
  | { type: 'done' }
  | { type: 'error'; message: string };

/** One earlier exchange, as text only: the thinking and lookups behind it are not sent again. */
export interface Said {
  role: 'user' | 'assistant';
  text: string;
}

/** One request to Claude, its words passed on as they arrive. Swapped for a stand-in in tests. */
export type Turn = (params: Params, onText: (delta: string) => void, signal: AbortSignal) => Promise<Message>;

// Opus for the reasoning over the books; medium effort, set explicitly, because answers are short and the tools do
// the adding up. Fallbacks let a declined request be retried on another model rather than just stopping.
export const askModel = () => process.env.CLAUDE_ASK_MODEL?.trim() || 'claude-opus-5-5';
export const askEnabled = () => !!process.env.ANTHROPIC_API_KEY?.trim();
const MAX_ROUNDS = 8;

let client: Anthropic | null = null;
export const claudeTurn: Turn = async (params, onText, signal) => {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY?.trim(), timeout: 60_000, maxRetries: 1 });
  const stream = client.beta.messages.stream(params, { signal });
  stream.on('text', onText);
  return stream.finalMessage();
};

/**
 * Answers one question: Claude looks things up with the read-only tools as often as it needs (up to a limit), and the
 * answer streams to `emit`. The conversation within a question is append-only, every turn sent back whole.
 */
export async function askKanjo(o: {
  ctx: AskContext;
  name: string;
  history: Said[];
  question: string;
  turn: Turn;
  emit: (e: AskEvent) => void;
  signal: AbortSignal;
  run?: typeof runTool;
}) {
  const run = o.run ?? runTool;
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [
    ...o.history.map((h) => ({ role: h.role, content: h.text })),
    { role: 'user', content: o.question },
  ];
  const system: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
    { type: 'text', text: STANDING, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: situation(o.ctx, o.name) },
  ];
  const tools = toolDefinitions();
  const used: ToolName[] = [];
  let unparseable = 0;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let said = false;
    let message: Message;
    try {
      message = await o.turn(
        {
          model: askModel(),
          max_tokens: 32_000,
          output_config: { effort: 'medium' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system,
          tools,
          messages,
        },
        (delta) => {
          said = true;
          o.emit({ type: 'text', text: delta });
        },
        o.signal,
      );
      unparseable = 0;
    } catch (err) {
      // A tool input streamed so badly it couldn't be parsed at all: ask again, a couple of times. Anything from the
      // API itself, or the person stopping, goes up to the caller.
      if (err instanceof Anthropic.APIError || o.signal.aborted || unparseable++ >= 2) throw err;
      if (said) o.emit({ type: 'reset' });
      continue;
    }

    if (message.stop_reason === 'refusal') {
      if (said) o.emit({ type: 'reset' });
      o.emit({
        type: 'text',
        text: 'I can’t help with that one. Ask me about your sales, costs, cash, suppliers or team.',
      });
      return { tools: used, rounds: round + 1 };
    }
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }

    const calls = message.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use');
    if (!calls.length) {
      if (message.stop_reason === 'max_tokens')
        o.emit({ type: 'text', text: '\n\n(The answer was cut short. Ask for less at once.)' });
      return { tools: used, rounds: round + 1 };
    }
    // A tool input cut off by the length limit can still look valid; never run it.
    if (message.stop_reason === 'max_tokens') throw new Error('A lookup was cut short');

    if (said) o.emit({ type: 'reset' });
    messages.push({ role: 'assistant', content: message.content });
    for (const name of new Set(calls.map((c) => c.name)))
      o.emit({ type: 'status', text: TOOL_STATUS[name as ToolName] ?? 'Looking that up' });
    const results = await Promise.all(
      calls.map(async (c): Promise<Anthropic.Beta.Messages.BetaToolResultBlockParam> => {
        const r = await run(o.ctx, c.name, c.input);
        used.push(c.name as ToolName);
        const source = r.isError ? null : sourceFor(o.ctx, c.name, c.input);
        if (source) o.emit({ type: 'source', ...source });
        return { type: 'tool_result', tool_use_id: c.id, content: r.content, ...(r.isError ? { is_error: true } : {}) };
      }),
    );
    messages.push({ role: 'user', content: results });
  }
  o.emit({
    type: 'text',
    text: 'That took more looking up than I can do in one go. Try a narrower question, like one week or one supplier.',
  });
  return { tools: used, rounds: MAX_ROUNDS };
}
