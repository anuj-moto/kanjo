import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// A stand-in for the Claude API on localhost. The Anthropic SDK reads ANTHROPIC_BASE_URL, so pointing that here sends
// Ask Kanjō, bill reading, order sorting and cost sorting to this server instead of Anthropic: no key, no cost, the same
// wire format. Replies are scripted per kind of call; with nothing scripted, Ask Kanjō looks up what's waiting with its
// own tool and answers with what the tool found, so an answer always carries the outlet's real figures.

export type Kind = 'ask' | 'bill' | 'order' | 'cost';
export interface Seen {
  kind: Kind;
  body: Record<string, unknown>;
}
export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}
export type AskReply = { text: string } | { tool: ToolCall };
export interface FakeClaude {
  url: string;
  seen: Seen[];
  /** Queues what the next call of this kind answers. Bill, order and cost take the structured answer; Ask Kanjō a text or a tool call. */
  script(kind: Kind, ...replies: unknown[]): void;
  /** The next calls of this kind fail with this HTTP status, as an outage would. */
  fail(kind: Kind, status: number, times?: number): void;
  close(): Promise<void>;
}

const textOf = (system: unknown): string =>
  typeof system === 'string'
    ? system
    : Array.isArray(system)
      ? system.map((b) => (b as { text?: string }).text ?? '').join('\n')
      : '';

function kindOf(body: Record<string, unknown>): Kind {
  if ((body.tools as { name: string }[] | undefined)?.some((t) => t.name === 'whats_waiting')) return 'ask';
  const system = textOf(body.system);
  if (/supplier bills/i.test(system)) return 'bill';
  if (/chef's order/i.test(system)) return 'order';
  return 'cost';
}

type Block = { type: string; text?: string; content?: unknown; tool_use_id?: string };
/** The latest tool result in the conversation, flattened to text, if the last turn was one. */
function lastToolResult(body: Record<string, unknown>): string | null {
  const messages = body.messages as { role: string; content: string | Block[] }[];
  const last = messages.at(-1);
  if (!last || typeof last.content === 'string') return null;
  const result = last.content.find((b) => b.type === 'tool_result');
  if (!result) return null;
  const c = result.content;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: Block) => b.text ?? '').join('') : JSON.stringify(c);
}

let ids = 0;
const message = (content: unknown[], stop: string) => ({
  id: `msg_fake_${++ids}`,
  type: 'message',
  role: 'assistant',
  model: 'claude-fake',
  content,
  stop_reason: stop,
  stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 50 },
});

function stream(res: ServerResponse, reply: AskReply) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const start = message([], '');
  send('message_start', {
    type: 'message_start',
    message: { ...start, stop_reason: null, usage: { input_tokens: 100, output_tokens: 1 } },
  });
  if ('text' in reply) {
    send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    // In two pieces, as a real answer streams.
    const half = Math.ceil(reply.text.length / 2);
    for (const part of [reply.text.slice(0, half), reply.text.slice(half)])
      if (part)
        send('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: part },
        });
    send('content_block_stop', { type: 'content_block_stop', index: 0 });
    send('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 50 },
    });
  } else {
    send('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: `toolu_fake_${++ids}`, name: reply.tool.name, input: {} },
    });
    send('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.tool.input) },
    });
    send('content_block_stop', { type: 'content_block_stop', index: 0 });
    send('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 50 },
    });
  }
  send('message_stop', { type: 'message_stop' });
  res.end();
}

/** Ask Kanjō with nothing scripted: look up what's waiting, then answer with what came back. */
function brain(body: Record<string, unknown>): AskReply {
  const found = lastToolResult(body);
  return found === null
    ? { tool: { name: 'whats_waiting', input: {} } }
    : { text: `Here is what the books say: ${found}` };
}

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let s = '';
    req.on('data', (c) => {
      s += c;
    });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });

export async function startFakeClaude(port = 0): Promise<FakeClaude> {
  const queues: Record<Kind, unknown[]> = { ask: [], bill: [], order: [], cost: [] };
  const failures: Record<Kind, { status: number; times: number } | null> = {
    ask: null,
    bill: null,
    order: null,
    cost: null,
  };
  const seen: Seen[] = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // The browser tests script this server from their own process.
    if (req.method === 'POST' && url.pathname === '/__script') {
      const { kind, replies } = JSON.parse(await read(req)) as { kind: Kind; replies: unknown[] };
      queues[kind].push(...replies);
      res.writeHead(204).end();
      return;
    }
    if (req.method !== 'POST' || !url.pathname.startsWith('/v1/messages')) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(await read(req)) as Record<string, unknown>;
    const kind = kindOf(body);
    seen.push({ kind, body });
    const failure = failures[kind];
    if (failure && failure.times > 0) {
      failure.times -= 1;
      res.writeHead(failure.status, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          type: 'error',
          error: { type: failure.status === 429 ? 'rate_limit_error' : 'api_error', message: 'Fake outage' },
        }),
      );
      return;
    }
    const next = queues[kind].shift();
    if (kind === 'ask') {
      const reply = (next as AskReply | undefined) ?? brain(body);
      if (body.stream) stream(res, reply);
      else
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(
            JSON.stringify(
              message(
                'text' in reply
                  ? [{ type: 'text', text: reply.text }]
                  : [{ type: 'tool_use', id: `toolu_fake_${++ids}`, name: reply.tool.name, input: reply.tool.input }],
                'text' in reply ? 'end_turn' : 'tool_use',
              ),
            ),
          );
      return;
    }
    // Structured output: the answer is JSON text that the SDK parses against the reader's schema.
    const fallback = kind === 'cost' ? { head: 'unsure' } : kind === 'order' ? { groups: [] } : { is_a_bill: false };
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(message([{ type: 'text', text: JSON.stringify(next ?? fallback) }], 'end_turn')));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const { port: bound } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${bound}`,
    seen,
    script: (kind, ...replies) => {
      queues[kind].push(...replies);
    },
    fail: (kind, status, times = 1) => {
      failures[kind] = { status, times };
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A bill reading in the reader's schema, from plain values. */
export function billReading(o: {
  supplier: string;
  invoice: string;
  date: string;
  lines: { item: string; qty: string; price: string; amount: string }[];
  total: string;
}) {
  const f = (value: string) => ({ status: 'read', value, snippet: value });
  const none = { status: 'absent', value: '', snippet: '' };
  return {
    is_a_bill: true,
    supplier_name: f(o.supplier),
    invoice_no: f(o.invoice),
    bill_date: f(o.date),
    lines: o.lines.map((l) => ({ item: f(l.item), qty: f(l.qty), unit_price: f(l.price), amount: f(l.amount) })),
    subtotal: f(o.total),
    discount: none,
    tax: none,
    tax_lines: [],
    freight: none,
    round_off: none,
    total: f(o.total),
  };
}
