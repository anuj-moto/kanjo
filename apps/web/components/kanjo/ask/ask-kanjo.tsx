'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  ClipboardList,
  Landmark,
  PieChart,
  Receipt,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  TrendingUp,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from 'cn';
import { blocks, type Inline } from '@/lib/answer';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { KanjoMark } from '../brand';
import { Notice } from '../notice';
import { ASSISTANT_NAME, ASSISTANT_SHORT, UNREACHABLE } from '@/lib/brand';

// Ask Kanjō: the owner's assistant, a panel beside the bell. They ask in their own words or tap a quick check; the answer streams
// in from /ask, which reads the books on the server. The chat lives on this device only, until they start a new one or
// switch outlet.

const QUICK: { icon: LucideIcon; label: string; ask: string }[] = [
  { icon: ClipboardList, label: 'What’s waiting for me?', ask: 'What’s waiting for me right now?' },
  { icon: TrendingUp, label: 'How did we do this week?', ask: 'How did we do this week, compared with last week?' },
  { icon: Wallet, label: 'Who do we owe?', ask: 'Who do we owe, and what’s due in the next 7 days?' },
  {
    icon: Landmark,
    label: 'Cash and bank now',
    ask: 'How much cash and bank do we have now, and how has it moved this month?',
  },
  { icon: PieChart, label: 'Where did the money go?', ask: 'Where did the money go this month?' },
  {
    icon: Receipt,
    label: 'How was yesterday?',
    ask: 'How was yesterday: sales, purchases, the cash count and the close?',
  },
  { icon: Users, label: 'What did the team do today?', ask: 'What did the team do today?' },
  {
    icon: ShieldAlert,
    label: 'Anything unusual?',
    ask: 'Is there anything unusual in the last 7 days I should look at?',
  },
];

interface Msg {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  status?: string;
  error?: string;
  done?: boolean;
  sources?: { label: string; href: string }[];
}

function Words({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.money ? (
          <span key={i} className={cn('whitespace-nowrap figures', p.bold ? 'font-bold' : 'font-semibold')}>
            {p.text}
          </span>
        ) : p.bold ? (
          <strong key={i} className="font-bold">
            {p.text}
          </strong>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** An answer drawn from its text: paragraphs, lists and bold, nothing that links or loads. */
export function Answer({ text }: { text: string }) {
  return (
    <div className="space-y-2.5 text-[0.9375rem] leading-relaxed">
      {blocks(text).map((b, i) =>
        b.kind === 'p' ? (
          <p key={i}>
            <Words parts={b.parts} />
          </p>
        ) : (
          (() => {
            const List = b.kind === 'ul' ? 'ul' : 'ol';
            return (
              <List
                key={i}
                className={cn(
                  'space-y-1.5 pl-5',
                  b.kind === 'ul'
                    ? 'list-disc marker:text-brand'
                    : 'list-decimal marker:font-semibold marker:text-muted-foreground',
                )}
              >
                {b.items.map((item, j) => (
                  <li key={j} className="pl-1">
                    <Words parts={item} />
                  </li>
                ))}
              </List>
            );
          })()
        ),
      )}
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  return (
    <p role="status" className="flex items-center gap-2.5 text-sm text-muted-foreground">
      <span aria-hidden className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1.5 animate-breathe rounded-full bg-primary"
            style={{ animationDelay: `${i * 180}ms` }}
          />
        ))}
      </span>
      {text}…
    </p>
  );
}

/** The chat: the messages so far, asking (with the answer streaming in), stopping, and starting again. */
function useChat(enabled: boolean) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const busy = msgs.some((m) => m.role === 'assistant' && !m.done);
  const stop = useRef<AbortController | null>(null);
  const seq = useRef(0);
  useEffect(() => () => stop.current?.abort(), []);
  const patch = (id: number, f: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === id ? f(m) : m)));

  async function ask(question: string, before: Msg[] = msgs) {
    const q = question.trim();
    if (!q || !enabled || before.some((m) => m.role === 'assistant' && !m.done)) return;
    // Earlier answers go back as text, the last six exchanges that were answered, so a follow-up ("and last month?")
    // makes sense. A question that failed or was stopped is left out.
    const history: { role: 'user' | 'assistant'; text: string }[] = [];
    before.forEach((m, i) => {
      const next = before[i + 1];
      if (m.role === 'user' && next?.role === 'assistant' && next.done && !next.error && next.text)
        history.push({ role: 'user', text: m.text }, { role: 'assistant', text: next.text });
    });
    const u = ++seq.current,
      a = ++seq.current;
    setMsgs([
      ...before,
      { id: u, role: 'user', text: q, done: true },
      { id: a, role: 'assistant', text: '', status: 'Reading your question' },
    ]);
    const ctrl = new AbortController();
    stop.current = ctrl;
    try {
      const res = await fetch('/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, history: history.slice(-12) }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const why = await res
          .json()
          .then((j: { message?: string }) => j.message)
          .catch(() => null);
        patch(a, (m) => ({
          ...m,
          done: true,
          status: undefined,
          error: why ?? `${ASSISTANT_NAME} couldn’t answer just now. Try again.`,
        }));
        return;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as {
            type: string;
            text?: string;
            message?: string;
            label?: string;
            href?: string;
          };
          if (e.type === 'status') patch(a, (m) => ({ ...m, status: e.text }));
          else if (e.type === 'text') patch(a, (m) => ({ ...m, status: undefined, text: m.text + (e.text ?? '') }));
          else if (e.type === 'reset') patch(a, (m) => ({ ...m, text: '' }));
          // Only links to the app's own entries, as the server built them.
          else if (e.type === 'source' && e.label && e.href?.startsWith('/entries')) {
            const s = { label: e.label, href: e.href };
            patch(a, (m) =>
              m.sources?.some((x) => x.href === s.href) ? m : { ...m, sources: [...(m.sources ?? []), s] },
            );
          } else if (e.type === 'error') patch(a, (m) => ({ ...m, done: true, status: undefined, error: e.message }));
          else if (e.type === 'done') patch(a, (m) => ({ ...m, done: true, status: undefined }));
        }
      }
      patch(a, (m) =>
        m.done
          ? m
          : {
              ...m,
              done: true,
              status: undefined,
              error: m.text ? undefined : 'The answer stopped part way. Try again.',
            },
      );
    } catch {
      patch(a, (m) => ({
        ...m,
        done: true,
        status: undefined,
        ...(ctrl.signal.aborted
          ? m.text
            ? { text: `${m.text}\n\n(Stopped.)` }
            : { error: 'Stopped.' }
          : { error: UNREACHABLE }),
      }));
    } finally {
      if (stop.current === ctrl) stop.current = null;
    }
  }

  return {
    msgs,
    busy,
    ask,
    stop: () => stop.current?.abort(),
    reset: () => {
      stop.current?.abort();
      setMsgs([]);
    },
    /** Asks the last question again, in place of the answer that failed. */
    retry: () => {
      const q = msgs.at(-2);
      if (q?.role === 'user') void ask(q.text, msgs.slice(0, -2));
    },
  };
}

type Chat = ReturnType<typeof useChat>;

function Panel({
  outlet,
  enabled,
  chat,
  onClose,
}: {
  outlet: string;
  enabled: boolean;
  chat: Chat;
  onClose: () => void;
}) {
  const { msgs, busy } = chat;
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (msgs.length) end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [msgs]);
  const send = (q: string) => {
    if (!q.trim() || busy) return;
    setDraft('');
    void chat.ask(q);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="relative flex items-center gap-3 border-b bg-card px-4 pt-[calc(env(safe-area-inset-top)+0.875rem)] pb-3.5">
        <span className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-brand">
          <Sparkles aria-hidden className="size-5" />
        </span>
        <div className="relative min-w-0 flex-1">
          <SheetTitle className="font-title text-[1.375rem] leading-tight font-medium text-foreground">
            {ASSISTANT_NAME}
          </SheetTitle>
          <SheetDescription className="truncate text-[0.8125rem] text-muted-foreground">
            About {outlet}. Reads the books, never changes them.
          </SheetDescription>
        </div>
        {msgs.length ? (
          <button
            type="button"
            onClick={chat.reset}
            aria-label="Start a new chat"
            className="relative grid size-11 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RotateCcw aria-hidden className="size-5" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${ASSISTANT_NAME}`}
          className="relative grid size-11 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X aria-hidden className="size-5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5" aria-live="polite">
        {!msgs.length ? (
          <div className="motion-safe:animate-rise">
            <h3 className="font-title text-xl font-semibold text-foreground">What would you like to know?</h3>
            <p className="mt-1.5 text-[0.9375rem] text-muted-foreground">
              Ask in your own words, or start with a quick check.
            </p>
            {!enabled ? (
              <Notice tone="quiet" className="mt-4" title="Not switched on yet">
                {ASSISTANT_NAME} needs the Claude key on the server. Once ANTHROPIC_API_KEY is set where the app runs,
                it answers here.
              </Notice>
            ) : null}
            <ul className="mt-5 grid grid-cols-2 gap-2.5">
              {QUICK.map((c) => (
                <li key={c.label}>
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => send(c.ask)}
                    className="flex h-full min-h-[5.25rem] w-full flex-col items-start justify-between gap-2 rounded-2xl border border-border/70 bg-card p-3.5 text-left transition-[background-color,transform] duration-150 hover:bg-accent/40 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-55"
                  >
                    <span className="grid size-8 place-items-center rounded-md bg-mint text-foreground/80">
                      <c.icon aria-hidden className="size-4" />
                    </span>
                    <span className="text-sm leading-snug font-semibold">{c.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className="space-y-5">
            {msgs.map((m) => (
              <li key={m.id} className={cn('flex', m.role === 'user' ? 'justify-end' : 'gap-3')}>
                {m.role === 'user' ? (
                  <p className="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-4 py-2.5 text-[0.9375rem] leading-relaxed whitespace-pre-wrap text-background motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1">
                    {m.text}
                  </p>
                ) : (
                  <>
                    <KanjoMark size="sm" className="mt-0.5" />
                    <div className="min-w-0 flex-1 pt-1">
                      {m.text ? <Answer text={m.text} /> : null}
                      {m.done && m.text && m.sources?.length ? (
                        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                          {m.sources.map((x) => (
                            <a key={x.href} href={x.href} className="font-semibold text-brand hover:underline">
                              {x.label}
                            </a>
                          ))}
                        </p>
                      ) : null}
                      {m.status ? <Thinking text={m.status} /> : null}
                      {m.error ? (
                        <div className="space-y-2.5">
                          <p className="text-[0.9375rem] text-destructive" role="alert">
                            {m.error}
                          </p>
                          {m === msgs.at(-1) && m.error !== 'Stopped.' ? (
                            <button
                              type="button"
                              onClick={chat.retry}
                              className="inline-flex h-11 items-center gap-2 rounded-md bg-secondary px-4 text-sm font-semibold transition-colors hover:bg-accent"
                            >
                              <RotateCcw aria-hidden className="size-4" />
                              Try again
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
        <div ref={end} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
        className="border-t bg-background px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
      >
        <div className="flex items-end gap-2 rounded-2xl border border-input bg-background p-1.5 pl-4 transition-[border-color,box-shadow] focus-within:border-brand focus-within:ring-[3px] focus-within:ring-ring/25">
          <label htmlFor="ask-kanjo" className="sr-only">
            Your question
          </label>
          <textarea
            id="ask-kanjo"
            value={draft}
            rows={1}
            maxLength={1000}
            disabled={!enabled}
            onChange={(e) => {
              setDraft(e.target.value);
              const t = e.currentTarget;
              t.style.height = 'auto';
              t.style.height = `${Math.min(t.scrollHeight, 128)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(draft);
              }
            }}
            placeholder={enabled ? 'Ask about sales, cash, suppliers…' : 'Not switched on yet'}
            enterKeyHint="send"
            className="max-h-32 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-base leading-6 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          {busy ? (
            <button
              type="button"
              onClick={chat.stop}
              aria-label="Stop the answer"
              className="grid size-11 shrink-0 place-items-center rounded-xl bg-secondary text-foreground transition-colors hover:bg-accent"
            >
              <Square aria-hidden className="size-4 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!enabled || !draft.trim()}
              aria-label="Ask"
              className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground transition-[background-color,transform] hover:bg-primary-hover active:scale-95 disabled:opacity-45"
            >
              <ArrowUp aria-hidden className="size-5" strokeWidth={2.5} />
            </button>
          )}
        </div>
        <p className="mt-2 px-1 text-center text-xs text-muted-foreground">
          {ASSISTANT_SHORT} can get things wrong. Check figures that matter on their screen.
        </p>
      </form>
    </div>
  );
}

/**
 * The button beside the bell, and the panel it opens: full screen on a phone, a side panel on a wide screen. Only the owner
 * gets it. Closing the panel keeps the chat; the shell keys this by outlet, so switching outlet starts a new one.
 */
export function AskKanjo({
  outlet,
  enabled,
  wide,
}: {
  outlet: { id: string; name: string };
  enabled: boolean;
  wide?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const chat = useChat(enabled);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {wide ? (
          <button
            type="button"
            aria-label={ASSISTANT_NAME}
            className="mx-1 inline-flex h-10 items-center gap-2 rounded-md bg-foreground/[0.045] px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:bg-foreground/[0.07] xl:px-4"
          >
            <Sparkles aria-hidden className="size-4 text-brand" strokeWidth={1.75} />
            <span className="hidden xl:inline">{ASSISTANT_NAME}</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label={ASSISTANT_NAME}
            className="grid size-11 place-items-center rounded-md text-brand transition-colors hover:bg-accent"
          >
            <Sparkles aria-hidden className="size-[1.25rem]" strokeWidth={1.6} />
          </button>
        )}
      </SheetTrigger>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-full gap-0 p-0 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          if (window.matchMedia('(pointer: coarse)').matches) e.preventDefault();
        }}
      >
        <Panel outlet={outlet.name} enabled={enabled} chat={chat} onClose={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
