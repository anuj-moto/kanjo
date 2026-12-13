// Loads the sample history for the owner's Insights into the LOCAL Supabase database (the Docker container `supabase start`
// runs), never a live one. It makes the outlet "Juhu (sample data)"; loading it again changes nothing.
//   npm run demo:insights -w @kanjo/web
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const project = readFileSync(`${root}supabase/config.toml`, 'utf8').match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
const container = `supabase_db_${project}`;
const running = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', container], { encoding: 'utf8' });
if (!project || running.stdout.trim() !== 'true') {
  console.error(`The local database (${container}) isn't running. Start it with \`supabase start\` first.`);
  process.exit(1);
}
const sql = readFileSync(`${root}supabase/demo/insights_demo.sql`, 'utf8');
const r = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], {
  input: sql,
  encoding: 'utf8',
});
process.stdout.write(r.stdout.replace(/^.*NOTICE:\s*/gm, ''));
process.stderr.write(r.stderr.replace(/^.*NOTICE:\s*/gm, ''));
process.exit(r.status ?? 1);
