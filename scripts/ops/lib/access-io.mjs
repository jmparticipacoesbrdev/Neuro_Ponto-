// A10-02/A07-01: E/S dos scripts do registro de acessos (conexão, chave, diretório).
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertPrivateFileMode, parseKeyHex } from './rekey.mjs';

export const FORBIDDEN_LOCAL_PORTS = new Set(['54321', '54322', '54323', '54324', '54325', '54326', '54327']);
const ENTRY_FILE = /^access-ledger-(\d{8})-[0-9A-Za-z]+\.json$/;

export class UsageError extends Error {}

/** Valida DB_URL: conexão direta postgresql:// e nunca as portas do outro projeto local. */
export function checkDbUrl(raw) {
  let url;
  try {
    url = new URL(raw ?? '');
  } catch {
    throw new UsageError('defina DB_URL (postgresql://...) com conexão direta ao Postgres.');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new UsageError('DB_URL deve usar postgresql://');
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (local && FORBIDDEN_LOCAL_PORTS.has(url.port)) {
    throw new UsageError(`porta ${url.port} pertence a outro projeto local; o Neuro Ponto usa 54420–54429.`);
  }
  return raw;
}

/** Chave HMAC do registro: só por arquivo regular 0600 (nunca por argumento ou variável). */
export function readLedgerKey(file) {
  if (!file) throw new UsageError('--key-file é obrigatório.');
  const fd = openSync(file, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UsageError('--key-file: não é um arquivo regular.');
    assertPrivateFileMode(st.mode, 'ACCESS_LEDGER_HMAC_KEY');
    return parseKeyHex(readFileSync(fd, 'utf8'), 'ACCESS_LEDGER_HMAC_KEY');
  } catch (e) {
    throw e instanceof UsageError ? e : new UsageError(e instanceof Error ? e.message : String(e));
  } finally {
    closeSync(fd);
  }
}

/** Diretório do registro: criado 0700; recusado se outros usuários puderem ler ou gravar. */
export function ensureLedgerDir(dir, create) {
  if (!dir) throw new UsageError('--dir/--ledger-dir é obrigatório.');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = statSync(dir);
  if (!st.isDirectory()) throw new UsageError(`${dir} não é um diretório.`);
  if ((st.mode & 0o077) !== 0) throw new UsageError(`${dir}: permissões abertas demais; use chmod 0700.`);
  return dir;
}

export function readLedgerEntries(dir) {
  const entries = [];
  for (const name of readdirSync(dir).sort()) {
    if (!ENTRY_FILE.test(name)) continue;
    const raw = readFileSync(path.join(dir, name), 'utf8');
    try {
      entries.push(JSON.parse(raw));
    } catch {
      entries.push({ v: -1, seq: Number(ENTRY_FILE.exec(name)[1]), file: name });
    }
  }
  return entries;
}

export function writeLedgerEntry(dir, entry) {
  const stamp = entry.taken_at.replace(/[-:.]/g, '');
  const file = path.join(dir, `access-ledger-${String(entry.seq).padStart(8, '0')}-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify(entry)}\n`, { flag: 'wx', mode: 0o600 });
  return file;
}

/** Última linha do stdout é sempre um JSON de relatório (sem segredos). */
export function report(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}
