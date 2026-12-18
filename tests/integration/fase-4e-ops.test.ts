import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptEmbedding, encryptEmbedding } from '@/domain/totem/biometrics';
import { decryptTextAes256Gcm, encryptTextAes256Gcm } from '@/domain/totem/totp';
import { rateLimitSubject, signRateLimitProof } from '@/domain/security/rate-limit-proof';

dotenv.config({ path: '.env.local' });
dotenv.config();

// Toda a Fase 4E roda num CLONE restaurado pelo próprio backup-verify (--keep-restore):
// o banco compartilhado (postgres) nunca é recifrado nem tem a signing_key trocada.
const LOCAL_BASE = 'postgresql://postgres:postgres@127.0.0.1:54422';
const OLD_BIO = process.env.BIOMETRIC_ENCRYPTION_KEY ?? '';
const NEW_BIO = randomBytes(32).toString('hex');
const EMBEDDING = Array.from({ length: 128 }, (_, i) => Math.fround(Math.cos(i) / 3));

const work = mkdtempSync(path.join(tmpdir(), 'np-4e-'));
let cloneDb = '';
let clone: pg.Client;

function envWithout(...names: string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const n of names) delete env[n];
  return env;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 120_000 });
  const last = r.stdout.trim().split('\n').filter(Boolean).pop() ?? '';
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(last);
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

function rotate(args: string[]) {
  return run('node', ['scripts/ops/rotate-keys.mjs', ...args], {
    ...envWithout('SUPABASE_SERVICE_ROLE_KEY'),
    DB_URL: `${LOCAL_BASE}/${cloneDb}`,
  });
}

function keyFile(name: string, value: string, mode = 0o600): string {
  const file = path.join(work, name);
  writeFileSync(file, `${value}\n`, { mode });
  chmodSync(file, mode);
  return file;
}

async function adminQuery<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: `${LOCAL_BASE}/postgres` });
  await c.connect();
  try {
    return (await c.query<T>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

async function secretsSnapshot() {
  return (await clone.query('SELECT id, totp_secret_encrypted FROM public.totem_devices ORDER BY id')).rows;
}

async function hashesDigest() {
  const { rows } = await clone.query(`
    SELECT md5(coalesce((SELECT string_agg(timesheet_hash || coalesce(signature_hash, ''), ',' ORDER BY id) FROM public.monthly_timesheets), '')
            || coalesce((SELECT string_agg(fiscal_hash || coalesce(previous_hash, ''), ',' ORDER BY id) FROM public.rep_fiscal_records), '')
            || coalesce((SELECT string_agg(integrity_hash, ',' ORDER BY id) FROM public.time_punches), '')
            || coalesce((SELECT string_agg(device_key_hash, ',' ORDER BY id) FROM public.totem_devices), '')) AS d`);
  return rows[0].d as string;
}

async function signingKeyHex() {
  const { rows } = await clone.query("SELECT encode(secret, 'hex') AS k FROM np_closure.signing_key");
  return rows[0].k as string;
}

describe('Fase 4E Integration — backup verificado e rotação de chaves', () => {
  beforeAll(() => {
    expect(OLD_BIO).toMatch(/^[0-9a-f]{64}$/i);
  });

  afterAll(async () => {
    await clone?.end().catch(() => {});
    if (cloneDb) await adminQuery(`DROP DATABASE IF EXISTS "${cloneDb}" WITH (FORCE)`);
    rmSync(work, { recursive: true, force: true });
  });

  it('backup-verify: dump + SHA-256 + restauração idêntica; banco temporário removido; arquivos 0600', async () => {
    const dir = path.join(work, 'bk');
    const r = run('bash', ['scripts/ops/backup-verify.sh'], { ...envWithout('DB_URL'), BACKUP_DIR: dir });
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'local', restore_db_kept: null });
    expect(Number(r.json?.tables)).toBeGreaterThan(40);
    const dump = String(r.json?.dump);
    expect(statSync(dump).mode & 0o777).toBe(0o600);
    expect(readFileSync(`${dump}.sha256`, 'utf8')).toContain(String(r.json?.sha256));
    // Nenhum segredo de ambiente vaza no relatório/log.
    for (const secret of [OLD_BIO, process.env.CLOSURE_HMAC_KEY ?? 'x'.repeat(64)]) {
      expect(r.stdout + r.stderr).not.toContain(secret);
    }
    const left = await adminQuery("SELECT datname FROM pg_database WHERE datname LIKE 'np_restore_%'");
    expect(left).toEqual([]);
  });

  it('recusa as portas 54321–54327 (outro projeto) em ambos os scripts', () => {
    const forbidden = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
    const b = run('bash', ['scripts/ops/backup-verify.sh'], { ...process.env, DB_URL: forbidden });
    expect(b.status).not.toBe(0);
    expect(b.stderr).toContain('54420–54429');
    const k = run('node', ['scripts/ops/rotate-keys.mjs', 'closure', '--out-file', path.join(work, 'x.env')], {
      ...process.env,
      DB_URL: forbidden,
    });
    expect(k.status).toBe(2);
    expect(k.stderr).toContain('54420–54429');
  });

  it('prepara o clone restaurado com dados cifrados pela chave atual', async () => {
    const r = run('bash', ['scripts/ops/backup-verify.sh', '--keep-restore'], {
      ...envWithout('DB_URL'),
      BACKUP_DIR: path.join(work, 'bk2'),
    });
    expect(r.status, r.stderr).toBe(0);
    cloneDb = String(r.json?.restore_db_kept);
    expect(cloneDb).toMatch(/^np_restore_[0-9a-z]+$/);

    clone = new pg.Client({ connectionString: `${LOCAL_BASE}/${cloneDb}` });
    await clone.connect();

    // Normaliza o clone: todo segredo TOTP passa a ser um v1 válido sob a chave atual.
    // Sem depender da ordem dos arquivos: garante ao menos um totem no clone.
    await clone.query(`
      INSERT INTO public.totem_devices (organization_id, company_id, branch_id, name, device_key_hash, totp_secret_encrypted, created_by_user_id)
      SELECT b.organization_id, b.company_id, b.id, 'Totem 4E', encode(extensions.gen_random_bytes(32), 'hex'), 'pendente',
             (SELECT m.user_id FROM public.organization_members m WHERE m.organization_id = b.organization_id LIMIT 1)
        FROM public.branches b
       WHERE NOT EXISTS (SELECT 1 FROM public.totem_devices)
         AND EXISTS (SELECT 1 FROM public.organization_members m WHERE m.organization_id = b.organization_id)
       LIMIT 1`);
    const devices = (await clone.query('SELECT id FROM public.totem_devices')).rows;
    expect(devices.length).toBeGreaterThan(0);
    for (const d of devices) {
      await clone.query('UPDATE public.totem_devices SET totp_secret_encrypted = $2 WHERE id = $1', [
        d.id,
        encryptTextAes256Gcm(`SECRET${String(d.id).slice(0, 8).toUpperCase()}`, OLD_BIO),
      ]);
    }
    await clone.query('DELETE FROM public.employee_biometric_templates');
    const emp = (await clone.query('SELECT id, organization_id, company_id FROM public.employees WHERE active ORDER BY id LIMIT 1')).rows[0];
    const consent = (await clone.query(
      `INSERT INTO public.biometric_consents (organization_id, company_id, employee_id, term_version, term_text_hash)
       VALUES ($1, $2, $3, 'LGPD-BIO-2026-v1', repeat('a', 64)) RETURNING id`,
      [emp.organization_id, emp.company_id, emp.id],
    )).rows[0];
    const sealed = encryptEmbedding(EMBEDDING, OLD_BIO);
    await clone.query(
      `INSERT INTO public.employee_biometric_templates
         (organization_id, company_id, employee_id, consent_id, embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim, model_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'test-model')`,
      [emp.organization_id, emp.company_id, emp.id, consent.id, sealed.ciphertext, sealed.iv, sealed.authTag, sealed.dim],
    );
  });

  it('biometric: chave nova com permissões abertas ou igual à antiga é recusada', () => {
    const oldFile = keyFile('old-open.key', OLD_BIO);
    const open = keyFile('new-open.key', NEW_BIO, 0o644);
    const r1 = rotate(['biometric', '--old-key-file', oldFile, '--new-key-file', open]);
    expect(r1.status).not.toBe(0);
    expect(r1.stderr).toContain('0600');
    const same = keyFile('same.key', `BIOMETRIC_ENCRYPTION_KEY=${OLD_BIO}`);
    const r2 = rotate(['biometric', '--old-key-file', oldFile, '--new-key-file', same]);
    expect(r2.status).toBe(2);
    expect(r1.stderr + r2.stderr).not.toContain(OLD_BIO);
    expect(r1.stderr).not.toContain(NEW_BIO);
  });

  it('biometric: uma linha ilegível aborta tudo (ROLLBACK), inclusive no --apply', async () => {
    const victim = (await secretsSnapshot())[0]!;
    await clone.query("UPDATE public.totem_devices SET totp_secret_encrypted = 'cifrado-de-teste' WHERE id = $1", [victim.id]);
    const before = await secretsSnapshot();
    const r = rotate(['biometric', '--old-key-file', keyFile('o1.key', OLD_BIO), '--new-key-file', keyFile('n1.key', NEW_BIO), '--apply']);
    expect(r.status).toBe(1);
    expect(r.json).toMatchObject({ ok: false, failures: 1 });
    expect(JSON.stringify(r.json)).toContain(victim.id);
    expect(await secretsSnapshot()).toEqual(before);
    await clone.query('UPDATE public.totem_devices SET totp_secret_encrypted = $2 WHERE id = $1', [
      victim.id,
      victim.totp_secret_encrypted,
    ]);
  });

  it('biometric: dry-run valida tudo e não altera nada', async () => {
    const before = await secretsSnapshot();
    const r = rotate(['biometric', '--old-key-file', keyFile('o2.key', OLD_BIO), '--new-key-file', keyFile('n2.key', NEW_BIO)]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'dry-run', biometric_templates: 1, audit_events: 0 });
    expect(await secretsSnapshot()).toEqual(before);
  });

  it('biometric --apply: recifra TOTP e embeddings numa transação e audita KEY_ROTATED por organização', async () => {
    const before = await secretsSnapshot();
    const plain = before.map((d) => decryptTextAes256Gcm(d.totp_secret_encrypted, OLD_BIO));
    const r = rotate(['biometric', '--old-key-file', keyFile('o3.key', OLD_BIO), '--new-key-file', keyFile('n3.key', NEW_BIO), '--apply']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'applied', totem_devices: before.length, biometric_templates: 1 });

    const after = await secretsSnapshot();
    after.forEach((d, i) => {
      expect(d.totp_secret_encrypted).not.toBe(before[i]!.totp_secret_encrypted);
      expect(decryptTextAes256Gcm(d.totp_secret_encrypted, NEW_BIO)).toBe(plain[i]);
      expect(() => decryptTextAes256Gcm(d.totp_secret_encrypted, OLD_BIO)).toThrow();
    });
    const t = (await clone.query(
      'SELECT embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim FROM public.employee_biometric_templates',
    )).rows[0];
    const sealed = { ciphertext: t.embedding_ciphertext, iv: t.embedding_iv, authTag: t.embedding_auth_tag, dim: t.embedding_dim };
    expect(decryptEmbedding(sealed, NEW_BIO)).toEqual(EMBEDDING);
    expect(() => decryptEmbedding(sealed, OLD_BIO)).toThrow();

    const orgs = Number((await clone.query('SELECT count(*) AS n FROM public.organizations')).rows[0].n);
    expect(r.json?.audit_events).toBe(orgs);
    const events = (await clone.query(
      "SELECT actor_user_id, target_table, metadata FROM public.security_audit_events WHERE event_type = 'KEY_ROTATED'",
    )).rows;
    expect(events).toHaveLength(orgs);
    for (const e of events) {
      expect(e.actor_user_id).toBeNull();
      expect(e.target_table).toBe('key_rotation');
      expect(e.metadata.key).toBe('BIOMETRIC_ENCRYPTION_KEY');
      expect(JSON.stringify(e.metadata)).not.toMatch(/[0-9a-f]{32}/);
    }
    // A chave antiga agora falha em todas as linhas: nova rotação com ela aborta.
    const again = rotate(['biometric', '--old-key-file', keyFile('o4.key', OLD_BIO), '--new-key-file', keyFile('n4.key', randomBytes(32).toString('hex'))]);
    expect(again.status).toBe(1);
  });

  it('np_audit.log_key_rotation não é executável por anon/authenticated/service_role (banco real)', async () => {
    // O clone é restaurado com --no-privileges; os GRANT/REVOKE são conferidos no banco migrado.
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const rows = await adminQuery<{ ok: boolean }>(
        "SELECT has_function_privilege($1, 'np_audit.log_key_rotation(text)', 'EXECUTE') AS ok",
        [role],
      );
      expect(rows[0]!.ok, role).toBe(false);
    }
  });

  it('closure: dry-run não troca a chave nem cria arquivo; --apply troca, grava 0600 e preserva hashes', async () => {
    const oldKey = await signingKeyHex();
    const digest = await hashesDigest();
    const out = path.join(work, 'closure.env');

    const dry = rotate(['closure', '--out-file', out]);
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, mode: 'dry-run', out_file: null });
    expect(existsSync(out)).toBe(false);
    expect(await signingKeyHex()).toBe(oldKey);

    const r = rotate(['closure', '--out-file', out, '--apply']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'applied' });
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const newKey = /^CLOSURE_HMAC_KEY=([0-9a-f]{64})\n$/.exec(readFileSync(out, 'utf8'))?.[1] ?? '';
    expect(newKey).toMatch(/^[0-9a-f]{64}$/);
    expect(newKey).not.toBe(oldKey);
    expect(await signingKeyHex()).toBe(newKey);
    expect(r.stdout + r.stderr).not.toContain(newKey);
    expect(await hashesDigest()).toBe(digest);

    // Provas assinadas com a chave antiga deixam de valer; com a nova, valem.
    const bucket = 'invitation_claim:user' as const;
    const subjectNew = rateLimitSubject(bucket, [randomUUID()], newKey);
    const ok = await clone.query('SELECT public.consume_rate_limit($1, $2, $3) AS r', [
      bucket, subjectNew, signRateLimitProof(bucket, subjectNew, newKey),
    ]);
    expect(ok.rows[0].r.allowed).toBe(true);
    const subjectOld = rateLimitSubject(bucket, [randomUUID()], oldKey);
    await expect(clone.query('SELECT public.consume_rate_limit($1, $2, $3)', [
      bucket, subjectOld, signRateLimitProof(bucket, subjectOld, oldKey),
    ])).rejects.toThrow();

    // Nunca sobrescreve um arquivo existente.
    const again = rotate(['closure', '--out-file', out, '--apply']);
    expect(again.status).toBe(2);
    expect(await signingKeyHex()).toBe(newKey);

    const audit = (await clone.query(
      "SELECT count(*) AS n FROM public.security_audit_events WHERE event_type = 'KEY_ROTATED' AND metadata->>'key' = 'CLOSURE_HMAC_KEY'",
    )).rows[0].n;
    expect(Number(audit)).toBe(Number((await clone.query('SELECT count(*) AS n FROM public.organizations')).rows[0].n));
  });

  it('o banco compartilhado não foi tocado (signing_key local igual ao .env.local)', async () => {
    const rows = await adminQuery<{ k: string }>("SELECT encode(secret, 'hex') AS k FROM np_closure.signing_key");
    expect(rows[0]!.k).toBe(process.env.CLOSURE_HMAC_KEY);
  });
});
