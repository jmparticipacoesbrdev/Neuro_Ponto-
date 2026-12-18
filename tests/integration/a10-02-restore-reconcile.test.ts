import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A10-02/A07-01: restaurar um backup não pode reabrir acesso revogado depois dele.
// Cenário inteiro em clones: "produção" = clone do banco local (backup-verify --keep-restore);
// "restaurado" = backup da produção restaurado (backup-verify com PG_SOURCE_DB). O banco
// compartilhado só é usado na prova HTTP da quarentena, com a liberação reposta no finally.
const LOCAL_BASE = 'postgresql://postgres:postgres@127.0.0.1:54422';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const LEDGER_KEY = randomBytes(32).toString('hex');

const work = mkdtempSync(path.join(tmpdir(), 'np-a1002-'));
const ledgerDir = path.join(work, 'ledger');
let prodDb = '';
let restoredDb = '';
const emptyDb = `np_restore_empty_${Date.now().toString(36)}`;
let dumpFile = '';
let prod: pg.Client;
let restored: pg.Client;

interface Fixture {
  offboarded: { employee: string; user: string };
  pinChanged: { employee: string; user: string; member: string };
  pinKept: string;
  consentEmployee: string;
  consent: string;
  template: string;
  reactivated: string;
  bannedUser: string;
  emailChangedUser: string;
  totemRevoked: string;
  totemKept: string;
  invitationRevoked: string;
  invitationKept: string;
}
const fx = {} as Fixture;

function cpfFrom(seed: number): string {
  const digits = Array.from(String(100_000_000 + (seed % 899_999_999)).padStart(9, '0'), Number);
  for (const len of [9, 10]) {
    const sum = digits.slice(0, len).reduce((acc, d, i) => acc + d * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    digits.push(r === 10 ? 0 : r);
  }
  return digits.join('');
}

function cnpjFrom(seed: number): string {
  const digits = Array.from(`${String(10_000_000 + (seed % 89_999_999)).padStart(8, '0')}0001`, Number);
  for (const weights of [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ]) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}

function envWithout(...names: string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const n of names) delete env[n];
  return env;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 180_000 });
  const last = r.stdout.trim().split('\n').filter(Boolean).pop() ?? '';
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(last);
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const opsEnv = (db: string) => ({ ...envWithout('SUPABASE_SERVICE_ROLE_KEY', 'DB_URL'), DB_URL: `${LOCAL_BASE}/${db}` });

function keyFile(name: string, value: string, mode = 0o600): string {
  const file = path.join(work, name);
  writeFileSync(file, `ACCESS_LEDGER_HMAC_KEY=${value}\n`, { mode });
  chmodSync(file, mode);
  return file;
}
const KEY_FILE = keyFile('ledger.key', LEDGER_KEY);

const snapshot = (dir = ledgerDir, key = KEY_FILE) =>
  run('node', ['scripts/ops/access-ledger.mjs', 'snapshot', '--dir', dir, '--key-file', key], opsEnv(prodDb));

const reconcile = (db: string, extra: string[], dir = ledgerDir, key = KEY_FILE) =>
  run('node', ['scripts/ops/restore-reconcile.mjs', '--ledger-dir', dir, '--key-file', key, '--dump', dumpFile, ...extra], opsEnv(db));

/** Cópia do registro só com os seq indicados (opcionalmente adulterando um deles). */
function ledgerCopy(name: string, seqs: number[], tamper?: (entry: Record<string, unknown>) => void): string {
  const dir = path.join(work, name);
  mkdirSync(dir, { mode: 0o700 });
  for (const file of readdirSync(ledgerDir)) {
    const seq = Number(/access-ledger-(\d{8})-/.exec(file)?.[1]);
    if (!seqs.includes(seq)) continue;
    const entry = JSON.parse(readFileSync(path.join(ledgerDir, file), 'utf8'));
    if (tamper && seq === Math.max(...seqs)) tamper(entry);
    writeFileSync(path.join(dir, file), JSON.stringify(entry), { mode: 0o600 });
  }
  return dir;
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

async function one<T extends pg.QueryResultRow>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await c.query<T>(sql, params);
  return rows[0] as T;
}

/** Estado de acesso relevante do cenário, para comparar antes/depois. */
async function accessView(c: pg.Client) {
  return one<Record<string, unknown>>(c, `
    SELECT (SELECT active FROM public.employees WHERE id = $1) AS offboarded_active,
           (SELECT count(*)::int FROM public.employee_totem_pins WHERE employee_id = $1) AS offboarded_pins,
           (SELECT pin_hash FROM public.employee_totem_pins WHERE employee_id = $2) AS changed_pin,
           (SELECT pin_hash FROM public.employee_totem_pins WHERE employee_id = $3) AS kept_pin,
           (SELECT status FROM public.biometric_consents WHERE id = $4) AS consent_status,
           (SELECT count(*)::int FROM public.employee_biometric_templates WHERE id = $5) AS template_rows,
           (SELECT active FROM public.employees WHERE id = $6) AS reactivated_active,
           (SELECT count(*)::int FROM public.employee_totem_pins WHERE employee_id = $6) AS reactivated_pins,
           (SELECT active FROM public.organization_members WHERE id = $7) AS member_active,
           (SELECT banned_until IS NOT NULL AND banned_until > now() FROM auth.users WHERE id = $8) AS user_banned,
           (SELECT encrypted_password FROM auth.users WHERE id = $9) AS changed_password,
           (SELECT banned_until IS NOT NULL AND banned_until > now() FROM auth.users WHERE id = $10) AS email_user_banned,
           (SELECT active FROM public.totem_devices WHERE id = $11) AS totem_revoked_active,
           (SELECT active FROM public.totem_devices WHERE id = $12) AS totem_kept_active,
           (SELECT revoked_at IS NULL FROM public.employee_invitations WHERE id = $13) AS invitation_revoked_open,
           (SELECT revoked_at IS NULL FROM public.employee_invitations WHERE id = $14) AS invitation_kept_open,
           (SELECT count(*)::int FROM auth.sessions) AS sessions,
           (SELECT count(*)::int FROM auth.refresh_tokens) AS refresh_tokens`,
  [fx.offboarded.employee, fx.pinChanged.employee, fx.pinKept, fx.consent, fx.template, fx.reactivated,
    fx.pinChanged.member, fx.bannedUser, fx.pinChanged.user, fx.emailChangedUser, fx.totemRevoked,
    fx.totemKept, fx.invitationRevoked, fx.invitationKept]);
}

async function released(c: pg.Client) {
  return (await one<{ r: boolean }>(c, 'SELECT np_restore.is_released() AS r')).r;
}

describe('A10-02/A07-01 Integration — restauração com reconciliação de acessos', () => {
  beforeAll(() => {
    expect(ANON_KEY).not.toBe('');
  });

  afterAll(async () => {
    await prod?.end().catch(() => {});
    await restored?.end().catch(() => {});
    for (const db of [prodDb, restoredDb, emptyDb]) {
      if (db) await adminQuery(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    }
    rmSync(work, { recursive: true, force: true });
  });

  it('prepara a "produção" (clone liberado) com credenciais, sessões e convites', async () => {
    const r = run('bash', ['scripts/ops/backup-verify.sh', '--keep-restore'], { ...envWithout('DB_URL'), BACKUP_DIR: path.join(work, 'bk0') });
    expect(r.status, r.stderr).toBe(0);
    prodDb = String(r.json?.restore_db_kept);
    prod = new pg.Client({ connectionString: `${LOCAL_BASE}/${prodDb}` });
    await prod.connect();

    // O clone vem de um dump sem a liberação: nasce em quarentena. Aqui ele é a produção.
    expect(await released(prod)).toBe(false);
    await prod.query(`SELECT np_restore.release('{"kind":"TEST_PRODUCTION"}'::jsonb)`);
    expect(await released(prod)).toBe(true);

    // Cenário próprio (sem depender do seed): organização, usuários com sessão, membros,
    // vínculos e totens criados direto no clone.
    const tag = randomUUID().slice(0, 8);
    const ids = {
      hr: randomUUID(), joao: randomUUID(), maria: randomUUID(), email: randomUUID(),
    };
    for (const [name, id] of Object.entries(ids)) {
      await prod.query(
        `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at)
         VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now())`,
        [id, `${name}-a1002-${tag}@test.local`, `bcrypt-de-teste-${id}`]);
      const session = randomUUID();
      await prod.query('INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2)', [session, id]);
      await prod.query(
        'INSERT INTO auth.refresh_tokens (token, user_id, session_id, revoked) VALUES ($1, $2, $3, false)',
        [randomUUID().replace(/-/g, ''), id, session]);
    }
    const org = (await one<{ id: string }>(prod,
      'INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id', [`Org A1002 ${tag}`, `org-a1002-${tag}`])).id;
    const company = (await one<{ id: string }>(prod,
      `INSERT INTO public.companies (organization_id, legal_name, trade_name, cnpj)
       VALUES ($1, $2, 'Empresa A1002', $3) RETURNING id`, [org, `Empresa A1002 ${tag} Ltda`, cnpjFrom(Date.now())])).id;
    const branch = (await one<{ id: string }>(prod,
      "INSERT INTO public.branches (organization_id, company_id, name, geofence_mode) VALUES ($1, $2, 'Matriz', 'NONE') RETURNING id",
      [org, company])).id;
    const schedule = (await one<{ id: string }>(prod,
      `INSERT INTO public.work_schedules (organization_id, name, schedule_type, daily_expected_minutes, break_minutes, entry_time, exit_time)
       VALUES ($1, '5x2', '5x2', 480, 60, '08:00', '17:00') RETURNING id`, [org])).id;
    const member = async (user: string, role: string) => (await one<{ id: string }>(prod,
      'INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, $3) RETURNING id', [org, user, role])).id;
    await member(ids.hr, 'hr');
    await member(ids.joao, 'employee');
    const mariaMember = await member(ids.maria, 'employee');
    let cpfSeed = Date.now();
    const employee = async (name: string, user: string | null) => (await one<{ id: string }>(prod,
      `INSERT INTO public.employees (organization_id, company_id, branch_id, work_schedule_id, user_id, full_name, cpf, admission_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '2026-01-02') RETURNING id`,
      [org, company, branch, schedule, user, `${name} A1002`, cpfFrom(cpfSeed++)])).id;
    const joao = await employee('João', ids.joao);
    const maria = await employee('Maria', ids.maria);
    fx.offboarded = { employee: joao, user: ids.joao };
    fx.pinChanged = { employee: maria, user: ids.maria, member: mariaMember };
    fx.pinKept = await employee('PIN mantido', null);
    fx.consentEmployee = await employee('Consentimento', null);
    fx.reactivated = await employee('Reativado', null);
    const inviteEmployees = [await employee('Convite 1', null), await employee('Convite 2', null)];
    fx.bannedUser = ids.hr;
    fx.emailChangedUser = ids.email;
    const totem = async (name: string) => (await one<{ id: string }>(prod,
      `INSERT INTO public.totem_devices (organization_id, company_id, branch_id, name, device_key_hash, totp_secret_encrypted, created_by_user_id)
       VALUES ($1, $2, $3, $4, encode(extensions.gen_random_bytes(32), 'hex'), 'cifrado-de-teste', $5) RETURNING id`,
      [org, company, branch, name, ids.hr])).id;
    [fx.totemRevoked, fx.totemKept] = [await totem('Totem revogado'), await totem('Totem mantido')];

    // Credenciais de partida (estado limpo e conhecido).
    await prod.query('DELETE FROM public.employee_totem_pins');
    await prod.query('DELETE FROM public.employee_biometric_templates');
    for (const id of [joao, maria, fx.pinKept, fx.reactivated]) {
      await prod.query(
        `INSERT INTO public.employee_totem_pins (employee_id, organization_id, company_id, pin_hash, updated_by_user_id)
         SELECT id, organization_id, company_id, 'hash-antigo-' || id, $2 FROM public.employees WHERE id = $1`, [id, fx.bannedUser]);
    }
    const consent = await one<{ id: string; organization_id: string; company_id: string }>(prod,
      `INSERT INTO public.biometric_consents (organization_id, company_id, employee_id, term_version, term_text_hash)
       SELECT organization_id, company_id, id, 'LGPD-BIO-2026-v1', repeat('a', 64) FROM public.employees WHERE id = $1
       RETURNING id, organization_id, company_id`, [fx.consentEmployee]);
    fx.consent = consent.id;
    fx.template = (await one<{ id: string }>(prod,
      `INSERT INTO public.employee_biometric_templates
         (organization_id, company_id, employee_id, consent_id, embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim, model_version)
       VALUES ($1, $2, $3, $4, 'Y2lmcmFkbw==', repeat('0', 24), repeat('0', 32), 128, 'test-model') RETURNING id`,
      [consent.organization_id, consent.company_id, fx.consentEmployee, consent.id])).id;
    // Vínculo desligado ANTES do backup (será reativado depois dele).
    await prod.query('UPDATE public.employees SET active = false WHERE id = $1', [fx.reactivated]);

    const invites: string[] = [];
    for (const e of inviteEmployees) {
      invites.push((await one<{ id: string }>(prod,
        `INSERT INTO public.employee_invitations (organization_id, company_id, employee_id, token_hash, expires_at, created_by_user_id)
         VALUES ($1, $2, $3, encode(extensions.gen_random_bytes(32), 'hex'), now() + interval '7 days', $4) RETURNING id`,
        [org, company, e, fx.bannedUser])).id);
    }
    [fx.invitationRevoked, fx.invitationKept] = invites as [string, string];

    const view = await accessView(prod);
    expect(view).toMatchObject({ offboarded_active: true, offboarded_pins: 1, consent_status: 'GRANTED', template_rows: 1, member_active: true, user_banned: false, totem_revoked_active: true, invitation_revoked_open: true });
    expect(view.sessions).toBeGreaterThan(0);
  });

  it('retrato 1, backup e mudanças de acesso depois do backup (retratos 2 e 3)', async () => {
    const s1 = snapshot();
    expect(s1.status, s1.stderr).toBe(0);
    expect(s1.json).toMatchObject({ ok: true, seq: 1 });
    // O retrato não carrega hashes de PIN nem de senha (só impressões HMAC).
    const raw = readFileSync(String(s1.json?.file), 'utf8');
    expect(raw).not.toContain('hash-antigo-');
    expect(raw).not.toContain('$2a$');
    expect(raw).not.toContain(LEDGER_KEY);

    const bk = run('bash', ['scripts/ops/backup-verify.sh', '--keep-restore'], {
      ...envWithout('DB_URL'), BACKUP_DIR: path.join(work, 'bk1'), PG_SOURCE_DB: prodDb,
    });
    expect(bk.status, bk.stderr).toBe(0);
    dumpFile = String(bk.json?.dump);
    restoredDb = String(bk.json?.restore_db_kept);
    const meta = JSON.parse(readFileSync(`${dumpFile}.meta.json`, 'utf8'));
    expect(meta).toMatchObject({ sha256: bk.json?.sha256, source_db: prodDb });
    expect(Date.parse(meta.snapshot_at)).toBeGreaterThan(Date.parse(String(s1.json?.taken_at)));

    // Depois do backup: desligamento, PIN trocado, membro suspenso, senha e e-mail trocados,
    // consentimento revogado, totem revogado, convite cancelado, reativação com PIN novo.
    await prod.query('UPDATE public.employees SET active = false WHERE id = $1', [fx.offboarded.employee]);
    await prod.query("UPDATE public.employee_totem_pins SET pin_hash = 'hash-novo' WHERE employee_id = $1", [fx.pinChanged.employee]);
    await prod.query('UPDATE public.organization_members SET active = false WHERE id = $1', [fx.pinChanged.member]);
    await prod.query("UPDATE auth.users SET encrypted_password = 'senha-nova-hash' WHERE id = $1", [fx.pinChanged.user]);
    await prod.query("UPDATE auth.users SET email = 'trocado-' || id || '@test.local' WHERE id = $1", [fx.emailChangedUser]);
    await prod.query('SELECT np_lgpd.purge_employee_biometrics($1, NULL, $2)', [fx.consentEmployee, 'REVOGACAO_TITULAR']);
    await prod.query('UPDATE public.totem_devices SET active = false WHERE id = $1', [fx.totemRevoked]);
    await prod.query('UPDATE public.employee_invitations SET revoked_at = now() WHERE id = $1', [fx.invitationRevoked]);
    await prod.query('UPDATE public.employees SET active = true WHERE id = $1', [fx.reactivated]);
    await prod.query(
      `INSERT INTO public.employee_totem_pins (employee_id, organization_id, company_id, pin_hash, updated_by_user_id)
       SELECT id, organization_id, company_id, 'hash-reativado', $2 FROM public.employees WHERE id = $1`, [fx.reactivated, fx.bannedUser]);
    const s2 = snapshot();
    expect(s2.json, s2.stderr).toMatchObject({ ok: true, seq: 2 });

    await prod.query("UPDATE auth.users SET banned_until = 'infinity' WHERE id = $1", [fx.bannedUser]);
    const s3 = snapshot();
    expect(s3.json, s3.stderr).toMatchObject({ ok: true, seq: 3 });
  });

  it('o banco restaurado nasce em quarentena e traz de volta os acessos revogados', async () => {
    restored = new pg.Client({ connectionString: `${LOCAL_BASE}/${restoredDb}` });
    await restored.connect();
    expect(await released(restored)).toBe(false);
    expect((await one<{ n: number }>(restored, 'SELECT count(*)::int AS n FROM np_restore.release')).n).toBe(0);
    // Liberação presa à instância: a da produção (dump de terceiros que a trouxesse) não vale aqui.
    const foreign = await one<{ system_identifier: string; database_oid: number }>(prod,
      'SELECT system_identifier, database_oid FROM np_restore.release WHERE revoked_at IS NULL');
    await restored.query(
      `INSERT INTO np_restore.release (system_identifier, database_oid, evidence) VALUES ($1, $2, '{"kind":"FOREIGN_COPY"}')`,
      [foreign.system_identifier, foreign.database_oid]);
    expect(await released(restored)).toBe(false);

    // Sem reconciliação, todo acesso revogado depois do backup voltaria a valer.
    const view = await accessView(restored);
    expect(view).toMatchObject({
      offboarded_active: true, offboarded_pins: 1, changed_pin: `hash-antigo-${fx.pinChanged.employee}`,
      consent_status: 'GRANTED', template_rows: 1, member_active: true, user_banned: false,
      email_user_banned: false, totem_revoked_active: true, invitation_revoked_open: true, reactivated_active: false,
    });
    expect(view.sessions).toBeGreaterThan(0);
  });

  it('recusa histórico incompleto, com lacuna, adulterado ou com outra chave', () => {
    const onlyBefore = reconcile(restoredDb, [], ledgerCopy('l-before', [1]));
    expect(onlyBefore.status).toBe(1);
    expect(onlyBefore.json).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });

    const noAnchor = reconcile(restoredDb, [], ledgerCopy('l-after', [2, 3]));
    expect(noAnchor.json).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });

    const gap = reconcile(restoredDb, [], ledgerCopy('l-gap', [1, 3]));
    expect(gap.json).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });

    const tamperedDir = ledgerCopy('l-tampered', [1, 2, 3], (e) => {
      const state = e.state as { employees: Array<{ id: string; active: boolean }> };
      for (const emp of state.employees) if (emp.id === fx.offboarded.employee) emp.active = true;
    });
    const tampered = reconcile(restoredDb, [], tamperedDir);
    expect(tampered.json).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });
    // Também não se anexa retrato novo a uma cadeia adulterada.
    const append = snapshot(tamperedDir);
    expect(append.status).toBe(1);
    expect(append.json).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });

    const otherKey = reconcile(restoredDb, [], ledgerDir, keyFile('other.key', randomBytes(32).toString('hex')));
    expect(otherKey.json).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });
  });

  it('recusa dump diferente do metadado, chave aberta, porta de outro projeto e esquema divergente', async () => {
    const copy = path.join(work, 'copia.dump');
    copyFileSync(dumpFile, copy);
    copyFileSync(`${dumpFile}.meta.json`, `${copy}.meta.json`);
    appendFileSync(copy, 'x');
    const dumpMismatch = run('node', ['scripts/ops/restore-reconcile.mjs', '--ledger-dir', ledgerDir, '--key-file', KEY_FILE, '--dump', copy], opsEnv(restoredDb));
    expect(dumpMismatch.json).toMatchObject({ ok: false, reason: 'DUMP_MISMATCH' });

    const open = reconcile(restoredDb, [], ledgerDir, keyFile('open.key', LEDGER_KEY, 0o644));
    expect(open.status).toBe(2);
    expect(open.stderr).toContain('0600');
    expect(open.stdout + open.stderr).not.toContain(LEDGER_KEY);

    const port = run('node', ['scripts/ops/restore-reconcile.mjs', '--quarantine'], {
      ...opsEnv(restoredDb), DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    });
    expect(port.status).toBe(2);
    expect(port.stderr).toContain('54420–54429');

    await restored.query("INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('99991231000000', 'a1002_probe')");
    try {
      const schema = reconcile(restoredDb, []);
      expect(schema.json).toMatchObject({ ok: false, reason: 'SCHEMA_MISMATCH', unknown: ['99991231000000'] });
    } finally {
      await restored.query("DELETE FROM supabase_migrations.schema_migrations WHERE version = '99991231000000'");
    }
  });

  it('recusa um banco já liberado (produção viva) sem tocar em nada', async () => {
    const before = await accessView(prod);
    const r = reconcile(prodDb, []);
    expect(r.status).toBe(1);
    expect(r.json).toMatchObject({ ok: false, reason: 'NOT_QUARANTINED' });
    expect(await accessView(prod)).toEqual(before);
  });

  it('--dry-run aplica e confere tudo, mas desfaz', async () => {
    const before = await accessView(restored);
    const r = reconcile(restoredDb, ['--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'dry-run', ledger: { anchor_seq: 1, latest_seq: 3 } });
    expect(await accessView(restored)).toEqual(before);
    expect(await released(restored)).toBe(false);
  });

  it('reconcilia com o retrato mais recente, encerra sessões e libera', async () => {
    const r = reconcile(restoredDb, []);
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ ok: true, mode: 'apply', ledger: { anchor_seq: 1, latest_seq: 3 } });
    // PIN do desligado (sem PIN no retrato) e PIN trocado; template do consentimento revogado.
    expect(r.json?.stale).toEqual({ pins: 2, templates: 1, passwords: 1, emails: 1 });

    expect(await accessView(restored)).toMatchObject({
      offboarded_active: false, offboarded_pins: 0,
      changed_pin: null, // PIN trocado depois do backup: invalidado, não reposto
      kept_pin: `hash-antigo-${fx.pinKept}`, // credencial igual ao retrato: preservada
      consent_status: 'REVOKED', template_rows: 0,
      reactivated_active: true, reactivated_pins: 0, // reativado sem credenciais
      member_active: false, user_banned: true, changed_password: '', email_user_banned: true,
      totem_revoked_active: false, totem_kept_active: true,
      invitation_revoked_open: false, invitation_kept_open: true,
      sessions: 0, refresh_tokens: 0,
    });
    const consent = await one<{ revocation_reason: string }>(restored, 'SELECT revocation_reason FROM public.biometric_consents WHERE id = $1', [fx.consent]);
    expect(consent.revocation_reason).toBe('REVOGACAO_RECONCILIADA');

    expect(await released(restored)).toBe(true);
    const ev = await one<{ evidence: Record<string, unknown> }>(restored, `SELECT evidence FROM np_restore.release WHERE revoked_at IS NULL AND evidence->>'kind' = 'RESTORE_RECONCILED'`);
    expect(ev.evidence).toMatchObject({ kind: 'RESTORE_RECONCILED', backup_source: 'dump', ledger: { latest_seq: 3 } });
    const latest = JSON.parse(readFileSync(path.join(ledgerDir, readdirSync(ledgerDir).sort().pop()!), 'utf8'));
    expect((await one<{ i: unknown[] }>(restored, 'SELECT np_restore.verify_access_snapshot($1::jsonb) AS i', [
      JSON.stringify(latest.state),
    ])).i).toEqual([]);

    // Segunda execução: já liberado.
    expect(reconcile(restoredDb, []).json).toMatchObject({ ok: false, reason: 'NOT_QUARANTINED' });
  });

  it('a liberação é trilha: não se apaga nem se altera, só se revoga uma vez', async () => {
    for (const c of [prod, restored]) {
      expect((await one<{ n: number }>(c, 'SELECT count(*)::int AS n FROM np_restore.release')).n).toBeGreaterThan(0);
      await expect(c.query('DELETE FROM np_restore.release')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query("UPDATE np_restore.release SET evidence = '{}'::jsonb")).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('UPDATE np_restore.release SET revoked_at = NULL')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('TRUNCATE np_restore.release')).rejects.toMatchObject({ code: '42501' });
    }
    expect(await released(prod)).toBe(true);
  });

  it('--initial-release: só libera banco sem organizações (instalação nova); idempotente', async () => {
    const withOrgs = run('node', ['scripts/ops/restore-reconcile.mjs', '--initial-release'], opsEnv(restoredDb));
    expect(withOrgs.status).toBe(1);
    expect(withOrgs.json).toMatchObject({ ok: false, reason: 'NOT_EMPTY' });

    // Banco só com o esquema (como depois das migrations numa instalação nova): quarentena.
    await adminQuery(`CREATE DATABASE "${emptyDb}"`);
    const load = spawnSync('bash', ['-c', `set -o pipefail
      docker exec supabase_db_neuro-ponto psql -U postgres -d ${emptyDb} -v ON_ERROR_STOP=1 -qc 'DROP SCHEMA public; CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions;' &&
      docker exec supabase_db_neuro-ponto pg_dump -U postgres -d postgres -s -n public -n auth -n supabase_migrations -n 'np_*' --no-owner --no-privileges |
      docker exec -i supabase_db_neuro-ponto psql -U postgres -d ${emptyDb} -v ON_ERROR_STOP=1 -q`], { encoding: 'utf8', timeout: 120_000 });
    expect(load.status, load.stderr).toBe(0);
    const empty = new pg.Client({ connectionString: `${LOCAL_BASE}/${emptyDb}` });
    await empty.connect();
    try {
      expect(await released(empty)).toBe(false);
      const first = run('node', ['scripts/ops/restore-reconcile.mjs', '--initial-release'], opsEnv(emptyDb));
      expect(first.status, first.stderr).toBe(0);
      expect(first.json).toMatchObject({ ok: true, mode: 'initial-release' });
      expect(await released(empty)).toBe(true);
      const again = run('node', ['scripts/ops/restore-reconcile.mjs', '--initial-release'], opsEnv(emptyDb));
      expect(again.json).toMatchObject({ ok: true, already_released: true });
    } finally {
      await empty.end();
    }
  });

  it('API em quarentena: anon e authenticated recebem 503 RESTORE_QUARANTINE; service_role passa', async () => {
    const rpc = (key: string) => fetch(`${SUPABASE_URL}/rest/v1/rpc/health_ping`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect((await rpc(ANON_KEY)).status).toBe(200);

    const q = run('node', ['scripts/ops/restore-reconcile.mjs', '--quarantine'], opsEnv('postgres'));
    try {
      expect(q.json, q.stderr).toMatchObject({ ok: true, mode: 'quarantine', releases_revoked: 1 });
      const blocked = await rpc(ANON_KEY);
      expect(blocked.status).toBe(503);
      expect(JSON.stringify(await blocked.json())).toContain('RESTORE_QUARANTINE');
      expect((await rpc(SERVICE_ROLE_KEY)).status).toBe(200);
    } finally {
      await adminQuery(`SELECT np_restore.release('{"kind":"TEST_A1002_RESTORE"}'::jsonb)`);
    }
    expect((await rpc(ANON_KEY)).status).toBe(200);
  });
});
