#!/usr/bin/env node
// Rotação de chaves (operação de plataforma, executar em janela de manutenção).
// Conexão Postgres DIRETA (papel postgres) via DB_URL — nunca service_role/PostgREST.
// Chaves entram apenas por arquivo 0600 (ou stdin com "-") e nunca são impressas.
// Sem --apply roda em dry-run: valida tudo e faz ROLLBACK.
//
//   DB_URL=... node scripts/ops/rotate-keys.mjs biometric --old-key-file F --new-key-file F [--apply]
//   DB_URL=... node scripts/ops/rotate-keys.mjs closure --out-file F [--apply]
import { createHmac } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import pg from 'pg';
import {
  assertPrivateFileMode,
  generateSigningKeyHex,
  parseKeyHex,
  rekeyEmbedding,
  rekeyTotpSecret,
} from './lib/rekey.mjs';

const USAGE = `Uso:
  DB_URL=postgresql://postgres:...@host:5432/postgres \\
    node scripts/ops/rotate-keys.mjs biometric --old-key-file <arq|-> --new-key-file <arq|-> [--apply]
  DB_URL=... node scripts/ops/rotate-keys.mjs closure --out-file <arq-novo> [--apply]`;

const FORBIDDEN_LOCAL_PORTS = new Set(['54321', '54322', '54323', '54324', '54325', '54326', '54327']);
const MAX_REPORTED_FAILURES = 20;

function fail(message, code = 1) {
  process.stderr.write(`rotate-keys: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, apply: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--old-key-file' || arg === '--new-key-file' || arg === '--out-file') {
      const value = rest[++i];
      if (!value) fail(`${arg} exige um caminho.\n${USAGE}`, 2);
      opts[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    } else fail(`argumento desconhecido: ${arg}\n${USAGE}`, 2);
  }
  return opts;
}

function dbUrl() {
  const raw = process.env.DB_URL ?? '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('defina DB_URL (postgresql://...) com conexão direta ao Postgres.', 2);
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) fail('DB_URL deve usar postgresql://', 2);
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (local && FORBIDDEN_LOCAL_PORTS.has(url.port)) {
    fail(`porta ${url.port} pertence a outro projeto local; o Neuro Ponto usa 54420–54429.`, 2);
  }
  return raw;
}

let stdinUsed = false;
function readKey(path, label) {
  if (!path) fail(`${label} ausente.\n${USAGE}`, 2);
  if (path === '-') {
    if (stdinUsed) fail('apenas uma chave pode vir do stdin.', 2);
    stdinUsed = true;
    return parseKeyHex(readFileSync(0, 'utf8'), label);
  }
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail(`${label}: não é um arquivo regular.`, 2);
    assertPrivateFileMode(st.mode, label);
    return parseKeyHex(readFileSync(fd, 'utf8'), label);
  } finally {
    closeSync(fd);
  }
}

async function connect() {
  const client = new pg.Client({ connectionString: dbUrl(), application_name: 'neuro-ponto-rotate-keys' });
  await client.connect();
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '15min'");
  return client;
}

async function rotateBiometric(opts) {
  const oldKey = readKey(opts.oldKeyFile, 'BIOMETRIC_ENCRYPTION_KEY antiga');
  const newKey = readKey(opts.newKeyFile, 'BIOMETRIC_ENCRYPTION_KEY nova');
  if (oldKey === newKey) fail('as chaves antiga e nova são iguais.', 2);

  const client = await connect();
  try {
    await client.query('BEGIN');
    // Bloqueia escritas concorrentes (novo totem/cadastro biométrico) até o COMMIT; leituras seguem.
    await client.query(
      'LOCK TABLE public.totem_devices, public.employee_biometric_templates IN SHARE ROW EXCLUSIVE MODE',
    );
    const devices = (await client.query(
      'SELECT id, totp_secret_encrypted FROM public.totem_devices ORDER BY id',
    )).rows;
    const templates = (await client.query(
      `SELECT id, embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim
         FROM public.employee_biometric_templates ORDER BY id`,
    )).rows;

    const failures = [];
    const deviceUpdates = [];
    for (const d of devices) {
      try {
        deviceUpdates.push([d.id, rekeyTotpSecret(d.totp_secret_encrypted, oldKey, newKey)]);
      } catch (e) {
        failures.push({ table: 'totem_devices', id: d.id, reason: e.message });
      }
    }
    const templateUpdates = [];
    for (const t of templates) {
      try {
        templateUpdates.push([t.id, rekeyEmbedding({
          ciphertext: t.embedding_ciphertext,
          iv: t.embedding_iv,
          authTag: t.embedding_auth_tag,
          dim: t.embedding_dim,
        }, oldKey, newKey)]);
      } catch (e) {
        failures.push({ table: 'employee_biometric_templates', id: t.id, reason: e.message });
      }
    }

    if (failures.length > 0) {
      await client.query('ROLLBACK');
      process.stdout.write(JSON.stringify({
        ok: false,
        key: 'BIOMETRIC_ENCRYPTION_KEY',
        mode: opts.apply ? 'apply' : 'dry-run',
        failures: failures.length,
        sample: failures.slice(0, MAX_REPORTED_FAILURES),
      }) + '\n');
      process.stderr.write('rotate-keys: nenhuma linha foi alterada (ROLLBACK).\n');
      return 1;
    }

    let auditEvents = 0;
    if (opts.apply) {
      for (const [id, value] of deviceUpdates) {
        await client.query('UPDATE public.totem_devices SET totp_secret_encrypted = $2 WHERE id = $1', [id, value]);
      }
      for (const [id, s] of templateUpdates) {
        await client.query(
          `UPDATE public.employee_biometric_templates
              SET embedding_ciphertext = $2, embedding_iv = $3, embedding_auth_tag = $4
            WHERE id = $1`,
          [id, s.ciphertext, s.iv, s.authTag],
        );
      }
      auditEvents = (await client.query(
        "SELECT np_audit.log_key_rotation('BIOMETRIC_ENCRYPTION_KEY') AS n",
      )).rows[0].n;
      await client.query('COMMIT');
    } else {
      await client.query('ROLLBACK');
    }

    process.stdout.write(JSON.stringify({
      ok: true,
      key: 'BIOMETRIC_ENCRYPTION_KEY',
      mode: opts.apply ? 'applied' : 'dry-run',
      totem_devices: deviceUpdates.length,
      biometric_templates: templateUpdates.length,
      audit_events: auditEvents,
    }) + '\n');
    return 0;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

function prepareOutFile(path) {
  if (!path) fail(`--out-file ausente.\n${USAGE}`, 2);
  const abs = resolve(path);
  if (existsSync(abs)) fail('--out-file já existe; escolha um arquivo novo (nada é sobrescrito).', 2);
  if (!statSync(dirname(abs)).isDirectory()) fail('diretório de --out-file inexistente.', 2);
  return abs;
}

async function rotateClosure(opts) {
  const outFile = prepareOutFile(opts.outFile);
  const newKey = generateSigningKeyHex();
  const probe = 'np-key-rotation-check-v1';
  const expected = createHmac('sha256', Buffer.from(newKey, 'hex')).update(probe, 'utf8').digest('hex');

  const client = await connect();
  let wrote = false;
  let committing = false;
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE np_closure.signing_key IN ACCESS EXCLUSIVE MODE');
    const updated = await client.query(
      "UPDATE np_closure.signing_key SET secret = decode($1, 'hex') WHERE singleton",
      [newKey],
    );
    if (updated.rowCount !== 1) throw new Error('np_closure.signing_key não encontrada (esperado 1 linha).');
    const check = (await client.query(
      `SELECT encode(extensions.hmac(convert_to($1, 'UTF8'), secret, 'sha256'), 'hex') AS proof
         FROM np_closure.signing_key`,
      [probe],
    )).rows[0].proof;
    if (check !== expected) throw new Error('verificação HMAC banco × aplicação falhou.');

    let auditEvents = 0;
    if (opts.apply) {
      auditEvents = (await client.query("SELECT np_audit.log_key_rotation('CLOSURE_HMAC_KEY') AS n")).rows[0].n;
      // Grava a chave ANTES do COMMIT: nunca existe chave no banco que o operador não tenha.
      const fd = openSync(outFile, 'wx', 0o600);
      try {
        writeSync(fd, `CLOSURE_HMAC_KEY=${newKey}\n`);
      } finally {
        closeSync(fd);
      }
      wrote = true;
      committing = true;
      await client.query('COMMIT');
    } else {
      await client.query('ROLLBACK');
    }

    process.stdout.write(JSON.stringify({
      ok: true,
      key: 'CLOSURE_HMAC_KEY',
      mode: opts.apply ? 'applied' : 'dry-run',
      out_file: opts.apply ? outFile : null,
      audit_events: auditEvents,
    }) + '\n');
    return 0;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (committing) {
      // Resultado do COMMIT incerto: preserve o arquivo e confira o banco manualmente.
      process.stderr.write(`rotate-keys: COMMIT incerto; arquivo mantido em ${outFile}. Confira a chave no banco antes de descartá-lo.\n`);
    } else if (wrote) {
      try {
        unlinkSync(outFile);
      } catch {
        /* melhor esforço */
      }
    }
    throw e;
  } finally {
    await client.end();
  }
}

const opts = parseArgs(process.argv.slice(2));
try {
  let code;
  if (opts.command === 'biometric') code = await rotateBiometric(opts);
  else if (opts.command === 'closure') code = await rotateClosure(opts);
  else fail(USAGE, 2);
  process.exitCode = code;
} catch (e) {
  fail(e instanceof Error ? e.message : 'erro inesperado');
}
