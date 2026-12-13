import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The product is generic: it names no customer, person, bank or city, carries no other currency, and keeps none of the
// old helpers. Every file of the product's code is read, code and comments alike. Its name is written in code in one
// place (and the wordmark), so a rename is one change; everywhere else uses PRODUCT_NAME. Tests, seeds and docs may
// name anything: only the product is scanned, with the scripts that ship beside it.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PRODUCT = [
  'apps/web/app',
  'apps/web/components',
  'apps/web/server',
  'apps/web/lib',
  'packages/core/src',
  'packages/reader/src',
  'apps/web/scripts',
  'scripts',
];
const PRODUCT_FILES = ['apps/web/next.config.mjs'];
const CODE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.sh']);

// Case doesn't matter: tried case-insensitively on every file scanned here, the list found nothing that wasn't a real
// hit (the one it found, an old supplier from the first customer's city in a comment, is gone).
const literally = (w: string): [string, RegExp] => [w, new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')];
const wholeWord = (w: string): [string, RegExp] => [w, new RegExp(`\\b${w.toLowerCase()}\\b`, 'i')];
// The old client's details and the old currency are base64-encoded, so they don't appear in the repository.
const decoded = (b64: string) => Buffer.from(b64, 'base64').toString('utf8');
/**
 * Words the product must not contain anywhere: the first customer's names and places, the old currency, brand, phone
 * code and local project name, and the old helpers.
 */
const BANNED: [string, RegExp][] = [
  ...[
    decoded('UmFodWw='),
    decoded('S2kgQ29udHJvbA=='),
    decoded('a2ktY29udHJvbA=='),
    decoded('WmVuaXRo'),
    decoded('TGFnb3M='),
    decoded('VmljdG9yaWEgSXNsYW5k'),
    decoded('w4hrbw=='),
    decoded('KzIzNA=='),
    decoded('4oKm'),
    decoded('bmFpcmE='),
    decoded('Zm9ybWF0TmFpcmE='),
    decoded('cGFyc2VOYWlyYQ=='),
    decoded('dG9kYXlMYWdvcw=='),
    decoded('Y2FsZW5kYXJEYXRlTGFnb3M='),
    decoded('bGFnb3NDbG9jaw=='),
    decoded('bGFnb3NEYXk='),
    decoded('bGFnb3NUaW1l'),
    decoded('bmduKA=='),
  ].map(literally),
  // Short ones only as whole words, so "task kind" is never taken for them.
  ...[decoded('QXNrIEtp'), decoded('S2kgQmFy'), decoded('RWtv')].map(wholeWord),
  // The two old aliases whose names stand alone: the old currency's code (now inr) and the old city's name (now ist).
  ...[decoded('bmdu'), decoded('bGFnb3M=')].map(wholeWord),
  // The fork's old internal names (its packages, cookies, settings and database helpers): Kanjō is a separate product.
  ['the old internal names', new RegExp(decoded('QGtpL3xcYmtpW18uXVthLXpdfFxiS0lfW0EtWl0='))],
];
/** An amount grouped the Western way with seven or more digits (4,800,000): India writes 48,00,000. */
const WESTERN_AMOUNT = /\b\d{1,3}(,\d{3}){2,}\b/;
/** The only files whose code (not comments) may spell the product's name. */
const NAMED_IN = new Set(['packages/core/src/brand.ts', 'apps/web/components/kanjo/brand.tsx']);
const NAME = 'Kanjō';

function filesIn(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : filesIn(path);
    return CODE.has(extname(e.name)) ? [path] : [];
  });
}

/**
 * The code without its comments: JSX comments, block and doc comments, and line comments. A comment opener inside a
 * string is not a comment: a // in a web address ("https://…"), or the /* of accept="image/*", which would otherwise
 * swallow the code up to the next comment's end. So a // or a /* counts only at the start of a line or after a space,
 * semicolon, comma or bracket.
 */
const withoutComments = (text: string) =>
  text
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/(^|[\s;,(){}[\]])\/\*[\s\S]*?\*\//g, '$1')
    .replace(/(^|[\s;,(){}[\]])\/\/.*$/gm, '$1');

const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const files = [...PRODUCT.flatMap(filesIn), ...PRODUCT_FILES];

describe('the product is generic', () => {
  it('reads the product’s code', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain('packages/core/src/brand.ts');
    expect(files).toContain('apps/web/components/kanjo/brand.tsx');
    expect(files).toContain('apps/web/app/globals.css');
    expect(files).toContain('apps/web/scripts/bootstrap.mjs');
    expect(files).toContain('apps/web/next.config.mjs');
    expect(files).toContain('scripts/share.sh');
  });

  it('names no customer, person, bank or city, no other currency and none of the old helpers, in code or comments', () => {
    const hits: string[] = [];
    for (const file of files) {
      read(file)
        .split('\n')
        .forEach((line, i) => {
          for (const [word, re] of BANNED) if (re.test(line)) hits.push(`${file}:${i + 1}: ${word}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it('writes no amount of seven or more digits grouped the Western way', () => {
    const hits: string[] = [];
    for (const file of files) {
      read(file)
        .split('\n')
        .forEach((line, i) => {
          if (WESTERN_AMOUNT.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
    expect(WESTERN_AMOUNT.test('Type it like 4,800,000.')).toBe(true);
    expect(WESTERN_AMOUNT.test('Type it like 48,00,000 or 4,80,000.')).toBe(false);
  });

  // Shell scripts can't read PRODUCT_NAME, so only the app's own code is held to this.
  it(`spells "${NAME}" in code only where the name is defined and in the wordmark`, () => {
    const hits: string[] = [];
    for (const file of files.filter((f) => !NAMED_IN.has(f) && !f.endsWith('.sh'))) {
      withoutComments(read(file))
        .split('\n')
        .forEach((line) => {
          if (line.includes(NAME)) hits.push(`${file}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
    expect(withoutComments(read('packages/core/src/brand.ts'))).toContain(`'${NAME}'`);
  });

  it('strips comments without taking a web address for one', () => {
    expect(
      withoutComments("const a = 'https://wa.me/'; // Kanjō\n/** Kanjō */ const b = 1;\n<p>{/* Kanjō */}x</p>"),
    ).toBe("const a = 'https://wa.me/'; \n const b = 1;\n<p>x</p>");
  });

  it('keeps the code after accept="image/*": the /* inside a string opens no comment, so a name below it is still checked', () => {
    const code =
      '<input type="file" accept="image/*" />\nconst label = \'Kanjō\';\n/** The next doc comment. */\nconst c = 2;';
    expect(withoutComments(code)).toBe(
      '<input type="file" accept="image/*" />\nconst label = \'Kanjō\';\n\nconst c = 2;',
    );
  });
});
