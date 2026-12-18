#!/usr/bin/env node
// A10-02/A07-01: reconciliação de acessos depois de restaurar um backup.
//
// O banco restaurado nasce em quarentena (a API recusa com RESTORE_QUARANTINE). Este script
// aplica o último retrato assinado do registro de acessos (scripts/ops/access-ledger.mjs) numa
// única transação, confere o resultado e só então libera a instância. Recusa se:
//   SCHEMA_MISMATCH      migrations do banco diferentes das do código;
//   LEDGER_INCOMPLETE    sem retrato anterior ao backup, sem retrato posterior ou com lacuna;
//   LEDGER_TAMPERED      assinatura, hash, elo ou data inconsistentes;
//   NOT_QUARANTINED      o banco já está liberado (proteção contra rodar em produção viva);
//   VERIFICATION_FAILED  o banco não ficou igual ao retrato (ROLLBACK).
//
//   DB_URL=... node scripts/ops/restore-reconcile.mjs --ledger-dir <dir> --key-file <arq-0600> \
//       (--dump <arquivo.dump> | --backup-at <ISO-8601>) [--dry-run]
//   DB_URL=... node scripts/ops/restore-reconcile.mjs --quarantine      # PITR / incidente
//   DB_URL=... node scripts/ops/restore-reconcile.mjs --initial-release # instalação nova (banco sem organizações)
//
// --dump usa o <dump>.meta.json do backup-verify (instante do snapshot) e confere o SHA-256.
// Saída: JSON no stdout (sem segredos). Exit 0 ok, 1 recusa, 2 uso.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { staleIds, verifyLedger } from './lib/access-ledger.mjs';
import {
  UsageError,
  checkDbUrl,
  ensureLedgerDir,
  readLedgerEntries,
  readLedgerKey,
  report,
} from './lib/access-io.mjs';
import { readCredentialFingerprints, staleCredentials } from './lib/access-state.mjs';

const USAGE = `Uso:
  DB_URL=... node scripts/ops/restore-reconcile.mjs --ledger-dir <dir> --key-file <arq> (--dump <arq> | --backup-at <ISO>) [--dry-run]
  DB_URL=... node scripts/ops/restore-reconcile.mjs --quarantine
  DB_URL=... node scripts/ops/restore-reconcile.mjs --initial-release`;
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations');

function parseArgs(argv) {
  const opts = { dryRun: false, quarantine: false, initialRelease: false };
  const valued = { '--ledger-dir': 'ledgerDir', '--key-file': 'keyFile', '--dump': 'dump', '--backup-at': 'backupAt' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--quarantine') opts.quarantine = true;
    else if (arg === '--initial-release') opts.initialRelease = true;
    else if (arg in valued) {
      const value = argv[++i];
      if (!value) throw new UsageError(`${arg} exige um valor.\n${USAGE}`);
      opts[valued[arg]] = value;
    } else throw new UsageError(`argumento desconhecido: ${arg}\n${USAGE}`);
  }
  if (opts.quarantine || opts.initialRelease) {
    const extra = Object.keys(opts).some((k) => !['dryRun', 'quarantine', 'initialRelease'].includes(k));
    if (extra || opts.dryRun || (opts.quarantine && opts.initialRelease)) {
      throw new UsageError(`--quarantine e --initial-release não aceitam outras opções.\n${USAGE}`);
    }
    return opts;
  }
  if (!opts.ledgerDir || !opts.keyFile) throw new UsageError(USAGE);
  if (Boolean(opts.dump) === Boolean(opts.backupAt)) throw new UsageError(`informe --dump OU --backup-at.\n${USAGE}`);
  return opts;
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Instante do backup: metadado do backup-verify (com SHA-256 conferido) ou informado (PITR). */
async function backupInstant(opts) {
  if (opts.backupAt) {
    const t = new Date(opts.backupAt);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(opts.backupAt) || !Number.isFinite(t.getTime())) {
      throw new UsageError('--backup-at deve ser uma data ISO-8601 com hora.');
    }
    return { backupAt: t.toISOString(), source: 'informed' };
  }
  const metaFile = `${opts.dump}.meta.json`;
  if (!existsSync(metaFile)) throw new UsageError(`${metaFile} não encontrado (gere o backup com backup-verify).`);
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  const actual = await sha256File(opts.dump);
  if (meta.sha256 !== actual) {
    return { error: { reason: 'DUMP_MISMATCH', detail: 'SHA-256 do dump não confere com o metadado' } };
  }
  const t = new Date(meta.snapshot_at);
  if (!Number.isFinite(t.getTime())) throw new UsageError(`${metaFile}: snapshot_at inválido.`);
  return { backupAt: t.toISOString(), source: 'dump', sha256: actual };
}

function expectedMigrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .map((f) => f.split('_')[0])
    .sort();
}

async function connect() {
  const client = new pg.Client({ connectionString: checkDbUrl(process.env.DB_URL), application_name: 'neuro-ponto-restore-reconcile' });
  await client.connect();
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '15min'");
  return client;
}

async function quarantine() {
  const client = await connect();
  try {
    const revoked = (await client.query('SELECT np_restore.quarantine() AS n')).rows[0].n;
    report({ ok: true, mode: 'quarantine', releases_revoked: revoked });
    return 0;
  } finally {
    await client.end();
  }
}

/** Instalação nova: libera só um banco sem nenhuma organização (nada a reconciliar). */
async function initialRelease() {
  const client = await connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE public.organizations IN SHARE MODE');
    const orgs = (await client.query('SELECT count(*)::int AS n FROM public.organizations')).rows[0].n;
    if (orgs > 0) {
      await client.query('ROLLBACK');
      report({ ok: false, reason: 'NOT_EMPTY', detail: 'há organizações: restaure com reconciliação, nunca libere direto' });
      return 1;
    }
    if ((await client.query('SELECT np_restore.is_released() AS r')).rows[0].r) {
      await client.query('ROLLBACK');
      report({ ok: true, mode: 'initial-release', already_released: true });
      return 0;
    }
    const id = (await client.query(`SELECT np_restore.release('{"kind":"INITIAL_RELEASE"}'::jsonb) AS id`)).rows[0].id;
    await client.query('COMMIT');
    report({ ok: true, mode: 'initial-release', release_id: Number(id) });
    return 0;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

async function reconcile(opts) {
  const key = readLedgerKey(opts.keyFile);
  const dir = ensureLedgerDir(opts.ledgerDir, false);
  const instant = await backupInstant(opts);
  if (instant.error) {
    report({ ok: false, ...instant.error });
    return 1;
  }
  const refuse = (reason, detail, extra = {}) => {
    report({ ok: false, reason, detail, backup_at: instant.backupAt, ...extra });
    return 1;
  };

  const ledger = verifyLedger(readLedgerEntries(dir), key, instant.backupAt);
  if (!ledger.ok) return refuse(ledger.reason, ledger.detail);
  const { anchor, latest } = ledger;
  const ledgerInfo = { anchor_seq: anchor.seq, latest_seq: latest.seq, latest_taken_at: latest.taken_at, latest_hash: latest.hash };

  const client = await connect();
  try {
    const applied = (await client.query('SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')).rows
      .map((r) => r.version);
    const expected = expectedMigrations();
    if (applied.join(',') !== expected.join(',')) {
      const missing = expected.filter((v) => !applied.includes(v));
      const unknown = applied.filter((v) => !expected.includes(v));
      return refuse('SCHEMA_MISMATCH', 'aplique as migrations do código antes de reconciliar', { missing, unknown });
    }

    await client.query('BEGIN');
    // Nada de escrita concorrente durante a reconciliação.
    await client.query(`LOCK TABLE public.organizations, public.organization_members, public.employees,
      public.totem_devices, public.biometric_consents, public.employee_biometric_templates,
      public.employee_totem_pins, public.employee_invitations IN SHARE ROW EXCLUSIVE MODE`);
    if ((await client.query('SELECT np_restore.is_released() AS r')).rows[0].r) {
      await client.query('ROLLBACK');
      return refuse('NOT_QUARANTINED', 'o banco já está liberado; em PITR rode --quarantine antes');
    }

    const stale = staleCredentials(await readCredentialFingerprints(client, key), latest.state, staleIds);
    const counts = (await client.query('SELECT np_restore.apply_access_snapshot($1::jsonb, $2::jsonb) AS c', [
      JSON.stringify(latest.state),
      JSON.stringify(stale),
    ])).rows[0].c;

    // Conferência: estrutura pelo banco; credenciais pelas impressões recalculadas.
    const issues = (await client.query('SELECT np_restore.verify_access_snapshot($1::jsonb) AS i', [JSON.stringify(latest.state)]))
      .rows[0].i;
    const after = staleCredentials(await readCredentialFingerprints(client, key), latest.state, staleIds);
    for (const id of after.pins) issues.push(`pin:${id}`);
    for (const id of after.templates) issues.push(`template:${id}`);
    for (const id of after.passwords) {
      const pwd = (await client.query("SELECT COALESCE(encrypted_password, '') = '' AS blank FROM auth.users WHERE id = $1", [id])).rows[0];
      if (pwd && !pwd.blank) issues.push(`password:${id}`);
    }
    if (issues.length > 0) {
      await client.query('ROLLBACK');
      return refuse('VERIFICATION_FAILED', 'o banco não ficou igual ao retrato', { issues: issues.slice(0, 50), ledger: ledgerInfo });
    }

    const staleCounts = Object.fromEntries(Object.entries(stale).map(([k, v]) => [k, v.length]));
    if (opts.dryRun) {
      await client.query('ROLLBACK');
      report({ ok: true, mode: 'dry-run', backup_at: instant.backupAt, ledger: ledgerInfo, applied: counts, stale: staleCounts });
      return 0;
    }
    const evidence = {
      kind: 'RESTORE_RECONCILED',
      backup_at: instant.backupAt,
      backup_source: instant.source,
      dump_sha256: instant.sha256 ?? null,
      ledger: ledgerInfo,
      applied: counts,
      stale: staleCounts,
    };
    const releaseId = (await client.query('SELECT np_restore.release($1::jsonb) AS id', [JSON.stringify(evidence)])).rows[0].id;
    await client.query('COMMIT');
    report({ ok: true, mode: 'apply', backup_at: instant.backupAt, ledger: ledgerInfo, applied: counts, stale: staleCounts, release_id: Number(releaseId) });
    return 0;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.quarantine) return quarantine();
  if (opts.initialRelease) return initialRelease();
  return reconcile(opts);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`restore-reconcile: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
