// Local development only. Never print the key or pass it in process arguments.
import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';

const file = '.env.local';
if (!lstatSync(file).isFile()) throw new Error('Esperado arquivo local regular');
const env = readFileSync(file, 'utf8');
if (!/^http:\/\/(localhost|127\.0\.0\.1):54421\/?$/.test(parse(env).NEXT_PUBLIC_SUPABASE_URL ?? '')) {
  throw new Error('Configuração exclusiva do Supabase local neuro-ponto');
}
const key = execFileSync('docker', [
  'exec', 'supabase_db_neuro-ponto', 'psql', '-U', 'postgres', '-Atc',
  "select encode(secret, 'hex') from np_closure.signing_key",
], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Chave de fechamento indisponível');
const remaining = env.replace(/^[ \t]*(?:export[ \t]+)?CLOSURE_HMAC_KEY[ \t]*=.*$/gm, '').trimEnd();
chmodSync(file, 0o600);
writeFileSync(file, remaining + '\nCLOSURE_HMAC_KEY=' + key + '\n');
