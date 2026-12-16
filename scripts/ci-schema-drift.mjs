// Drift check: o schema aplicado no banco local deve ser exatamente o das migrations.
// Ignora apenas o artefato conhecido da extensão pg_net (instalada pela plataforma
// Supabase no banco local, ausente no shadow DB usado pelo diff).
import { execFileSync } from 'node:child_process';

const raw = execFileSync('npx', ['supabase', 'db', 'diff', '--local'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});

let sql = raw;
try {
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed.diff === 'string') sql = parsed.diff;
} catch {
  // saída em texto puro (versões/terminais sem modo JSON)
}

const IGNORED = [/^drop extension if exists "pg_net";$/i];
const statements = sql
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('--') && !IGNORED.some((re) => re.test(line)));

if (statements.length > 0) {
  console.error('::error::Schema do banco diverge das migrations:');
  console.error(statements.join('\n'));
  process.exit(1);
}
console.log('[ci] Sem drift entre banco e migrations.');
