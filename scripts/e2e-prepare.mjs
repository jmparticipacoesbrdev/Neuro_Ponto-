// Prepara o Supabase LOCAL do Neuro Ponto para a suite E2E (Playwright).
// Uso exclusivo em desenvolvimento: recria o banco (portas 54420-54429),
// sincroniza CLOSURE_HMAC_KEY no .env.local e roda o seed programatico.
// Nunca toca em outros projetos Supabase (ex.: faixa 54321-54327).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';

const env = parse(readFileSync('.env.local', 'utf8'));
const url = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):54421\/?$/.test(url)) {
  throw new Error('E2E bloqueado: NEXT_PUBLIC_SUPABASE_URL deve apontar para o Supabase local neuro-ponto (porta 54421).');
}

const config = readFileSync('supabase/config.toml', 'utf8');
if (!/project_id\s*=\s*"neuro-ponto"/.test(config) || !/\[db\][^[]*port\s*=\s*54422/.test(config)) {
  throw new Error('E2E bloqueado: supabase/config.toml nao corresponde ao projeto local neuro-ponto (db 54422).');
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

console.log('[e2e] Recriando banco local (supabase db reset --local)...');
run('npx', ['supabase', 'db', 'reset', '--local']);

console.log('[e2e] Sincronizando CLOSURE_HMAC_KEY no .env.local...');
run('node', ['supabase/configure-closure-key.mjs']);

console.log('[e2e] Rodando seed...');
run('npm', ['run', 'db:seed']);

console.log('[e2e] Banco pronto.');
