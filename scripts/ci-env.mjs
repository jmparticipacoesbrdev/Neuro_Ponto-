// Gera o .env.local do CI a partir do Supabase efêmero do runner (`supabase status`).
// Uso exclusivo no GitHub Actions: recusa rodar fora do CI ou sobrescrever um .env.local.
// As chaves são da instância descartável do job e são mascaradas no log.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';

if (process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('scripts/ci-env.mjs é exclusivo do GitHub Actions.');
}
if (existsSync('.env.local')) {
  throw new Error('.env.local já existe; o CI não sobrescreve arquivos de ambiente.');
}

const status = parse(execFileSync('npx', ['supabase', 'status', '-o', 'env'], { encoding: 'utf8' }));
const url = status.API_URL ?? '';
if (!/^http:\/\/127\.0\.0\.1:54421\/?$/.test(url)) {
  throw new Error('Supabase do CI fora da porta esperada (54421).');
}
const anonKey = status.ANON_KEY ?? '';
const serviceRoleKey = status.SERVICE_ROLE_KEY ?? '';
if (!anonKey || !serviceRoleKey) throw new Error('Chaves do Supabase do CI indisponíveis.');

const biometricKey = randomBytes(32).toString('hex');
for (const secret of [anonKey, serviceRoleKey, biometricKey]) {
  console.log(`::add-mask::${secret}`);
}

writeFileSync(
  '.env.local',
  [
    `NEXT_PUBLIC_SUPABASE_URL=${url}`,
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=${anonKey}`,
    `SUPABASE_SERVICE_ROLE_KEY=${serviceRoleKey}`,
    `BIOMETRIC_ENCRYPTION_KEY=${biometricKey}`,
    'CLOSURE_HMAC_KEY=',
    '',
  ].join('\n'),
  { mode: 0o600 },
);
console.log('[ci] .env.local gerado para o Supabase efêmero do job.');
