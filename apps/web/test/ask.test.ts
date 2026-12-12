import { describe, expect, it } from 'vitest';
import type { BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages';
import { askKanjo, type AskEvent, type Turn } from '@/server/ask/run';
import { runTool, TOOL_NAMES, toolDefinitions, type AskContext } from '@/server/ask/tools';

// Ask Kanjō without Claude or the database: a stand-in plays Claude's turns, and another stands in for the lookups, so the
// loop's rules can be checked exactly. The tool guards that run before any read are checked for real.

const BANDRA = { id: 'o1', name: 'Saffron & Salt Bandra', businessId: 'b1', salesSource: 'pos_report' as const };
const PUNE = { id: 'o2', name: 'Saffron & Salt Koregaon Park', businessId: 'b1', salesSource: 'pos_report' as const };
const ctx: AskContext = {
  me: 'owner-1',
  outlet: BANDRA,
  outlets: [BANDRA, PUNE],
  today: '2026-10-29',
  business: 'Saffron & Salt',
};

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };
const reply = (stop: string, ...content: Block[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    stop_reason: stop,
    content,
    usage: {},
  }) as unknown as BetaMessage;
const say = (text: string): Block => ({ type: 'text', text });
const call = (id: string, name: string, input: unknown = {}): Block => ({ type: 'tool_use', id, name, input });

/** Plays the given replies in order, saying each reply's text as it "streams", and keeps every request it was sent. */
function script(...replies: (BetaMessage | Error)[]) {
  const sent: BetaMessageStreamParams[] = [];
  const turn: Turn = async (params, onText) => {
    sent.push(structuredClone(params));
    const r = replies.shift();
    if (!r) throw new Error('no more replies');
    if (r instanceof Error) throw r;
    for (const b of r.content) if (b.type === 'text') onText(b.text);
    return r;
  };
  return { turn, sent };
}

async function ask(
  turn: Turn,
  run: typeof runTool = async () => ({ content: '{}', isError: false }),
  history: { role: 'user' | 'assistant'; text: string }[] = [],
) {
  const events: AskEvent[] = [];
  const result = await askKanjo({
    ctx,
    name: 'Vikram',
    history,
    question: 'What’s waiting for me?',
    turn,
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    run,
  });
  return {
    events,
    result,
    text: events
      .filter((e) => e.type === 'text')
      .map((e) => (e as { text: string }).text)
      .join(''),
  };
}

describe('the conversation with Claude', () => {
  it('asks Opus at medium effort, with fallbacks, a cached standing prompt and all six read-only tools', async () => {
    const s = script(reply('end_turn', say('All clear.')));
    const { text } = await ask(s.turn);
    expect(text).toBe('All clear.');
    const p = s.sent[0]!;
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.output_config).toEqual({ effort: 'medium' });
    expect(p.betas).toContain('server-side-fallback-2026-07-01');
    expect(p.fallbacks).toBe('default');
    expect((p.tools ?? []).map((t) => (t as { name: string }).name)).toEqual(TOOL_NAMES);
    const system = p.system as { text: string; cache_control?: unknown }[];
    expect(system[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(system[1]!.text).toContain('Saffron & Salt Bandra');
    expect(system[1]!.text).toContain('Saffron & Salt Koregaon Park');
    expect(system[1]!.text).toContain('India time (IST)');
    expect(system[1]!.text).toContain('Vikram, owner of Saffron & Salt');
  });

  it('runs the lookups Claude asks for, sends every result back in one turn, and clears words said on the way', async () => {
    const s = script(
      reply('tool_use', say('Let me check.'), call('t1', 'money_owed', { days_ahead: 7 }), call('t2', 'whats_waiting')),
      reply('end_turn', say('You owe **₹5,000** this week.')),
    );
    const ran: string[] = [];
    const { events, text, result } = await ask(s.turn, async (_c, name) => {
      ran.push(name);
      return name === 'whats_waiting'
        ? { content: 'The books could not be read just now.', isError: true }
        : { content: '{"owed":"₹5,000"}', isError: false };
    });
    expect(ran.sort()).toEqual(['money_owed', 'whats_waiting']);
    expect(result.tools.sort()).toEqual(['money_owed', 'whats_waiting']);
    expect(events.map((e) => e.type)).toEqual(['text', 'reset', 'status', 'status', 'text']);
    expect(text).toBe('Let me check.You owe **₹5,000** this week.'); // the screen clears the first part on "reset"
    const second = s.sent[1]!.messages;
    expect(second).toHaveLength(3); // the question, Claude's turn whole, then the results together
    expect(second[1]!.role).toBe('assistant');
    const results = second[2]!.content as { type: string; tool_use_id: string; content: string; is_error?: boolean }[];
    expect(results.map((r) => r.tool_use_id)).toEqual(['t1', 't2']);
    expect(results[0]!.is_error).toBeUndefined();
    expect(results[1]!.is_error).toBe(true);
  });

  it('sends earlier exchanges as plain text before the question', async () => {
    const s = script(reply('end_turn', say('Last month was better.')));
    await ask(s.turn, undefined, [
      { role: 'user', text: 'How was this month?' },
      { role: 'assistant', text: 'Up 4%.' },
    ]);
    expect(s.sent[0]!.messages).toEqual([
      { role: 'user', content: 'How was this month?' },
      { role: 'assistant', content: 'Up 4%.' },
      { role: 'user', content: 'What’s waiting for me?' },
    ]);
  });

  it('says it can’t help when the request is declined, and never runs that turn’s tools', async () => {
    const s = script(reply('refusal', call('t1', 'whats_waiting')));
    let ran = 0;
    const { text } = await ask(s.turn, async () => {
      ran++;
      return { content: '{}', isError: false };
    });
    expect(ran).toBe(0);
    expect(text).toMatch(/can’t help/);
  });

  it('never runs a lookup whose input was cut off by the length limit', async () => {
    const s = script(reply('max_tokens', call('t1', 'find_transactions', { from: '2026-10-01' })));
    let ran = 0;
    await expect(
      ask(s.turn, async () => {
        ran++;
        return { content: '{}', isError: false };
      }),
    ).rejects.toThrow(/cut short/);
    expect(ran).toBe(0);
  });

  it('stops after eight rounds of looking up and says so', async () => {
    const s = script(...Array.from({ length: 9 }, (_, i) => reply('tool_use', call(`t${i}`, 'whats_waiting'))));
    const { text, result } = await ask(s.turn);
    expect(s.sent).toHaveLength(8);
    expect(result.rounds).toBe(8);
    expect(text).toMatch(/narrower question/);
  });

  it('asks again when a streamed tool input couldn’t be parsed, but only twice', async () => {
    const ok = script(new Error('bad json'), reply('end_turn', say('Done.')));
    expect((await ask(ok.turn)).text).toBe('Done.');
    const bad = script(new Error('bad json'), new Error('bad json'), new Error('bad json'));
    await expect(ask(bad.turn)).rejects.toThrow('bad json');
  });
});

describe('the lookups', () => {
  it('are described to Claude from the same schemas their inputs are checked against', () => {
    const defs = toolDefinitions();
    expect(defs.map((d) => d.name)).toEqual(TOOL_NAMES);
    for (const d of defs) {
      expect(d.input_schema.type).toBe('object');
      expect(d.input_schema).not.toHaveProperty('$schema');
      expect(d.eager_input_streaming).toBe(true);
      expect(d.description!.length).toBeGreaterThan(60);
    }
    expect(defs.find((d) => d.name === 'business_summary')!.input_schema.required).toEqual(['from', 'to']);
  });

  it('refuse input that doesn’t fit, before reading anything', async () => {
    expect(await runTool(ctx, 'pay_supplier', {})).toEqual({
      content: 'There is no tool called pay_supplier.',
      isError: true,
    });
    const r = await runTool(ctx, 'business_summary', { from: '1 Oct', to: '2026-10-29' });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/from/);
    expect((await runTool(ctx, 'money_owed', { days_ahead: 500 })).isError).toBe(true);
  });

  it('keep to the owner’s own outlets and to sensible periods', async () => {
    expect(await runTool(ctx, 'whats_waiting', { outlet: 'Juhu' })).toEqual({
      content: 'No outlet called "Juhu". Your outlets: Saffron & Salt Bandra, Saffron & Salt Koregaon Park.',
      isError: true,
    });
    expect((await runTool(ctx, 'business_summary', { from: '2024-01-01', to: '2026-10-29' })).content).toMatch(
      /longer than 731 days/,
    );
    expect((await runTool(ctx, 'find_transactions', { from: '2026-10-29', to: '2026-10-01' })).content).toMatch(
      /starts .* after it ends/,
    );
    expect((await runTool(ctx, 'day_at_outlet', { date: '2026-11-02' })).content).toMatch(/hasn't happened yet/);
  });
});
