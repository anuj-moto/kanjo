// Runs SQL from stdin on the hosted database and prints what `psql -qAt` would: each row's fields joined by |, one row
// a line. The month seeder calls it in place of `docker exec … psql` when it loads into the hosted project
// (SEED_TARGET=hosted). It goes through the Supabase CLI's linked project (`supabase db query --linked`, the Management
// API), so no database password is needed: only `supabase login` and `supabase link`, already done for `db push`.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let sql = '';
for await (const chunk of process.stdin) sql += chunk;

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'kanjo-seed-'));
const file = join(dir, 'query.sql');
writeFileSync(file, sql);
try {
  const out = execFileSync('supabase', ['db', 'query', '--linked', '-f', file, '--output-format', 'json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  const rows = JSON.parse(out.slice(out.indexOf('{'))).rows ?? [];
  process.stdout.write(
    rows
      .map((r) =>
        Object.values(r)
          .map((v) => (v === null ? '' : String(v)))
          .join('|'),
      )
      .join('\n'),
  );
} catch (e) {
  process.stderr.write(String(e.stderr || e.message));
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
