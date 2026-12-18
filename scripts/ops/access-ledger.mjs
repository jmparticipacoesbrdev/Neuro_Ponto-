#!/usr/bin/env node
// A10-02/A07-01: registro de acessos fora do banco. Cada execução grava um retrato assinado do
// estado de acesso (vínculos, membros, usuários, totens, consentimentos, convites e impressões
// HMAC de PINs, templates, senhas e e-mails), encadeado ao anterior. Rodar com frequência
// (cron, ex.: a cada 15 min) e logo depois de desligamentos, bloqueios e revogações; guardar o
// diretório FORA do servidor do banco e com cópia (ver docs/operacao-producao.md, seção 1).
//
//   DB_URL=postgresql://... node scripts/ops/access-ledger.mjs snapshot --dir <dir> --key-file <arq-0600>
//
// Conexão direta (papel postgres), nunca service_role/PostgREST. Saída: JSON no stdout.
import pg from 'pg';
import { buildLedgerEntry, verifyChain } from './lib/access-ledger.mjs';
import {
  UsageError,
  checkDbUrl,
  ensureLedgerDir,
  readLedgerEntries,
  readLedgerKey,
  report,
  writeLedgerEntry,
} from './lib/access-io.mjs';
import { readAccessState } from './lib/access-state.mjs';

const USAGE = 'Uso: DB_URL=postgresql://... node scripts/ops/access-ledger.mjs snapshot --dir <dir> --key-file <arq>';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== 'snapshot') throw new UsageError(USAGE);
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--dir' || arg === '--key-file') {
      const value = rest[++i];
      if (!value) throw new UsageError(`${arg} exige um caminho.\n${USAGE}`);
      opts[arg === '--dir' ? 'dir' : 'keyFile'] = value;
    } else throw new UsageError(`argumento desconhecido: ${arg}\n${USAGE}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const key = readLedgerKey(opts.keyFile);
  const dir = ensureLedgerDir(opts.dir, true);
  const url = checkDbUrl(process.env.DB_URL);

  const existing = readLedgerEntries(dir);
  let prev = null;
  if (existing.length > 0) {
    const chain = verifyChain(existing, key);
    if (!chain.ok) {
      report({ ok: false, reason: chain.reason, detail: chain.detail });
      return 1;
    }
    prev = chain.sorted[chain.sorted.length - 1];
  }

  const client = new pg.Client({ connectionString: url, application_name: 'neuro-ponto-access-ledger' });
  await client.connect();
  let state;
  let takenAt;
  try {
    await client.query("SET statement_timeout = '5min'");
    // Um único snapshot: o retrato é coerente entre as tabelas.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    takenAt = (await client.query('SELECT now() AS t')).rows[0].t;
    state = await readAccessState(client, key);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }

  if (prev && !(new Date(takenAt).getTime() > Date.parse(prev.taken_at))) {
    report({ ok: false, reason: 'LEDGER_CLOCK', detail: 'relógio do banco anterior ao último retrato' });
    return 1;
  }
  const entry = buildLedgerEntry({ prev, seq: prev ? prev.seq + 1 : 1, takenAt, state }, key);
  const file = writeLedgerEntry(dir, entry);
  report({
    ok: true,
    seq: entry.seq,
    taken_at: entry.taken_at,
    hash: entry.hash,
    file,
    counts: {
      employees: state.employees.length,
      members: state.members.length,
      users: state.users.length,
      totems: state.totems.length,
      pins: Object.keys(state.pins).length,
      templates: Object.keys(state.templates).length,
    },
  });
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`access-ledger: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
