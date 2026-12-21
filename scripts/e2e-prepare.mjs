// Prepara o Supabase LOCAL do Neuro Ponto para a suite E2E (Playwright).
// Uso exclusivo em desenvolvimento: recria o banco (portas 54420-54429),
// sincroniza CLOSURE_HMAC_KEY no .env.local, libera a instalação nova (A10-02)
// e roda o seed programatico.
// Nunca toca em outros projetos Supabase (ex.: faixa 54321-54327).
import { execFileSync, execSync } from 'node:child_process';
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

// No Windows, npx/npm são .cmd e o Node só os executa via shell; os argumentos daqui são
// literais fixos, então a linha de comando montada não recebe entrada externa.
const run = (cmd, args) =>
  process.platform === 'win32'
    ? execSync([cmd, ...args].join(' '), { stdio: 'inherit' })
    : execFileSync(cmd, args, { stdio: 'inherit' });

// O webServer do Playwright roda `next build` na mesma pasta .next do `next dev`: com o
// servidor de desenvolvimento ligado, um sobrescreve o outro.
const devRunning = await fetch('http://localhost:3000/login', { signal: AbortSignal.timeout(2000) }).then(
  () => true,
  () => false,
);
if (devRunning) {
  throw new Error('E2E bloqueado: há um servidor na porta 3000 (npm run dev?). Pare-o antes de rodar o E2E.');
}

console.log('[e2e] Recriando banco local (supabase db reset --local)...');
run('npx', ['supabase', 'db', 'reset', '--local']);

console.log('[e2e] Sincronizando CLOSURE_HMAC_KEY no .env.local...');
run('node', ['supabase/configure-closure-key.mjs']);

// A10-02: banco recém-criado nasce em quarentena; libera antes do seed (sem organizações).
console.log('[e2e] Liberando a instalação nova (restore-reconcile --initial-release)...');
execFileSync('node', ['scripts/ops/restore-reconcile.mjs', '--initial-release'], {
  stdio: 'inherit',
  env: { ...process.env, DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54422/postgres' },
});

console.log('[e2e] Rodando seed...');
run('npm', ['run', 'db:seed']);

console.log('[e2e] Banco pronto.');
