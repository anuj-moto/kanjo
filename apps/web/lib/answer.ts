// Ask Kanjō's answers are plain text with a little structure: paragraphs, "- " lists, numbered lists and **bold**. This
// turns that text into blocks to draw, and nothing else: there are no links, images or HTML, so an answer can't fetch
// anything or send anything anywhere. A markdown link keeps its words and loses its address; a web address stays text.

export interface Inline {
  text: string;
  bold?: boolean;
  money?: boolean;
}
export type Block = { kind: 'p'; parts: Inline[] } | { kind: 'ul' | 'ol'; items: Inline[][] };

const MONEY = /(−?-?₹\s?\d[\d,]*(?:\.\d{1,2})?(?:\s?(?:k|m|bn|million|billion|lakh|lakhs|crore|crores)\b)?)/;

/** Bold runs and rupee amounts within one line. */
export function inline(line: string): Inline[] {
  const clean = line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // an image: its alt text only
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // a link: its words only
    .replace(/`([^`]*)`/g, '$1');
  const out: Inline[] = [];
  clean.split(/(\*\*[^*]+\*\*)/).forEach((chunk) => {
    if (!chunk) return;
    const bold = chunk.startsWith('**') && chunk.endsWith('**') && chunk.length > 4;
    const body = bold ? chunk.slice(2, -2) : chunk.replace(/\*\*/g, '');
    body.split(MONEY).forEach((piece, i) => {
      if (piece) out.push({ text: piece, ...(bold ? { bold } : {}), ...(i % 2 ? { money: true } : {}) });
    });
  });
  return out;
}

const BULLET = /^\s*(?:[-*•])\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;

/** The answer as paragraphs and lists. A "# heading" reads as a bold line; table rules are dropped. */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: 'p', parts: inline(para.join(' ')) });
    para = [];
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim() || /^\s*(?:-{3,}|\|?[\s:|-]+\|[\s:|-]*)$/.test(line)) {
      flush();
      continue;
    }
    const b = BULLET.exec(line),
      n = b ? null : NUMBER.exec(line);
    if (b || n) {
      flush();
      const kind = b ? 'ul' : 'ol';
      const last = out.at(-1);
      const item = inline((b ?? n)![1]!);
      if (last && last.kind === kind) last.items.push(item);
      else out.push({ kind, items: [item] });
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: 'p', parts: inline(`**${heading[1]!.replace(/\*\*/g, '')}**`) });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}
