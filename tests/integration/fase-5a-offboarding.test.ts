import { randomBytes } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptEmbedding } from '@/domain/totem/biometrics';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A07-01: a inativação do colaborador revoga o consentimento biométrico, elimina o
// template e o PIN do kiosk na MESMA transação, preservando marcações e o termo.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const BIO_KEY = process.env.BIOMETRIC_ENCRYPTION_KEY ?? randomBytes(32).toString('hex');
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';

let db: pg.Client;
let hrUserId = '';
const hr = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });

function validCpf(): string {
  const base = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (base.every((d) => d === base[0])) base[0] = (base[0]! + 1) % 10;
  const digit = (digits: number[]) => {
    const sum = digits.reduce((acc, d, i) => acc + d * (digits.length + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = digit(base);
  const d2 = digit([...base, d1]);
  return [...base, d1, d2].join('');
}

interface Fixture {
  employeeId: string;
  consentId: string | null;
}

async function createEmployee(opts: { active?: boolean; biometric?: boolean; pin?: boolean } = {}): Promise<Fixture> {
  const ref = (await db.query("SELECT organization_id, company_id, branch_id, work_schedule_id FROM public.employees WHERE cpf = '11144477735'")).rows[0];
  const emp = (await db.query(
    `INSERT INTO public.employees (organization_id, company_id, branch_id, work_schedule_id, full_name, cpf, admission_date, active)
     VALUES ($1, $2, $3, $4, $5, $6, '2026-01-05', $7) RETURNING id`,
    [ref.organization_id, ref.company_id, ref.branch_id, ref.work_schedule_id, `Desligamento ${Date.now()}`, validCpf(), opts.active ?? true],
  )).rows[0];
  let consentId: string | null = null;
  if (opts.biometric) {
    consentId = (await db.query(
      `INSERT INTO public.biometric_consents (organization_id, company_id, employee_id, term_version, term_text_hash)
       VALUES ($1, $2, $3, 'LGPD-BIO-2026-v1', repeat('b', 64)) RETURNING id`,
      [ref.organization_id, ref.company_id, emp.id],
    )).rows[0].id;
    const sealed = encryptEmbedding(Array.from({ length: 64 }, (_, i) => i / 64), BIO_KEY);
    await db.query(
      `INSERT INTO public.employee_biometric_templates
         (organization_id, company_id, employee_id, consent_id, embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim, model_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 64, 'test-model')`,
      [ref.organization_id, ref.company_id, emp.id, consentId, sealed.ciphertext, sealed.iv, sealed.authTag],
    );
  }
  if (opts.pin) {
    await db.query(
      `INSERT INTO public.employee_totem_pins (employee_id, organization_id, company_id, pin_hash, updated_by_user_id)
       VALUES ($1, $2, $3, 'scrypt$teste', $4)`,
      [emp.id, ref.organization_id, ref.company_id, hrUserId],
    );
  }
  return { employeeId: emp.id, consentId };
}

async function state(employeeId: string) {
  const q = async (sql: string) => Number((await db.query(sql, [employeeId])).rows[0].n);
  return {
    active: (await db.query('SELECT active FROM public.employees WHERE id = $1', [employeeId])).rows[0].active as boolean,
    templates: await q('SELECT count(*) AS n FROM public.employee_biometric_templates WHERE employee_id = $1'),
    pins: await q('SELECT count(*) AS n FROM public.employee_totem_pins WHERE employee_id = $1'),
    granted: await q("SELECT count(*) AS n FROM public.biometric_consents WHERE employee_id = $1 AND status = 'GRANTED'"),
    revoked: await q("SELECT count(*) AS n FROM public.biometric_consents WHERE employee_id = $1 AND status = 'REVOKED'"),
  };
}

async function inactivateAsHr(employeeId: string, terminatedAt = '2026-12-15') {
  return hr.from('employees').update({ active: false, terminated_at: terminatedAt }).eq('id', employeeId).select('id');
}

describe('Fase 5A Integration — desligamento elimina biometria e PIN (A07-01)', () => {
  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    const { data, error } = await hr.auth.signInWithPassword({ email: 'rh@neuroponto.local', password: 'NeuroPonto123!' });
    if (error || !data.user) throw new Error(`login RH falhou: ${error?.message}`);
    hrUserId = data.user.id;
  });

  afterAll(async () => {
    await hr.auth.signOut();
    await db.end();
  });

  it('inativação pelo RH revoga o consentimento, apaga template e PIN na mesma transação', async () => {
    const f = await createEmployee({ biometric: true, pin: true });
    expect(await state(f.employeeId)).toMatchObject({ active: true, templates: 1, pins: 1, granted: 1 });

    const { error } = await inactivateAsHr(f.employeeId);
    expect(error).toBeNull();

    expect(await state(f.employeeId)).toEqual({ active: false, templates: 0, pins: 0, granted: 0, revoked: 1 });
    const consent = (await db.query(
      'SELECT revoked_by_user_id, revocation_reason, revoked_at FROM public.biometric_consents WHERE id = $1',
      [f.consentId],
    )).rows[0];
    expect(consent.revoked_by_user_id).toBe(hrUserId);
    expect(consent.revocation_reason).toBe('DESLIGAMENTO');
    expect(consent.revoked_at).not.toBeNull();

    const audit = (await db.query(
      "SELECT actor_user_id FROM public.security_audit_events WHERE event_type = 'LGPD_CONSENT_REVOKED' AND target_id = $1",
      [f.consentId],
    )).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_user_id).toBe(hrUserId);
  });

  it('colaborador sem biometria nem PIN é inativado normalmente; repetir a inativação é inofensivo', async () => {
    const f = await createEmployee();
    expect((await inactivateAsHr(f.employeeId)).error).toBeNull();
    expect((await inactivateAsHr(f.employeeId, '2026-12-16')).error).toBeNull();
    expect(await state(f.employeeId)).toEqual({ active: false, templates: 0, pins: 0, granted: 0, revoked: 0 });
  });

  it('falha na inativação não apaga nada (tudo ou nada)', async () => {
    const f = await createEmployee({ biometric: true, pin: true });
    // terminated_at anterior à admissão viola a CHECK: o UPDATE inteiro é desfeito.
    const { error } = await inactivateAsHr(f.employeeId, '2025-01-01');
    expect(error).not.toBeNull();
    expect(await state(f.employeeId)).toEqual({ active: true, templates: 1, pins: 1, granted: 1, revoked: 0 });
  });

  it('outras alterações do cadastro não tocam na biometria', async () => {
    const f = await createEmployee({ biometric: true, pin: true });
    const { error } = await hr.from('employees').update({ full_name: 'Nome Alterado Teste' }).eq('id', f.employeeId);
    expect(error).toBeNull();
    expect(await state(f.employeeId)).toMatchObject({ active: true, templates: 1, pins: 1, granted: 1 });
  });

  it('reativação exige novo consentimento para recadastrar a biometria', async () => {
    const f = await createEmployee({ biometric: true });
    expect((await inactivateAsHr(f.employeeId)).error).toBeNull();
    const { error } = await hr.from('employees').update({ active: true, terminated_at: null }).eq('id', f.employeeId);
    expect(error).toBeNull();
    const sealed = encryptEmbedding(Array.from({ length: 64 }, () => 0.5), BIO_KEY);
    await expect(db.query(
      `INSERT INTO public.employee_biometric_templates
         (organization_id, company_id, employee_id, consent_id, embedding_ciphertext, embedding_iv, embedding_auth_tag, embedding_dim, model_version)
       SELECT organization_id, company_id, id, $2, $3, $4, $5, 64, 'test-model' FROM public.employees WHERE id = $1`,
      [f.employeeId, f.consentId, sealed.ciphertext, sealed.iv, sealed.authTag],
    )).rejects.toThrow(/BIOMETRIC_CONSENT_REQUIRED/);
  });

  it('regularização: inativos que já tinham biometria são purgados pela rotina da migration', async () => {
    // Legado anterior à 5A: inativação gravada sem triggers (session_replication_role = replica).
    const f = await createEmployee({ biometric: true, pin: true });
    await db.query('BEGIN');
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query("UPDATE public.employees SET active = false, terminated_at = '2026-12-01' WHERE id = $1", [f.employeeId]);
    await db.query('COMMIT');
    expect(await state(f.employeeId)).toMatchObject({ active: false, templates: 1, pins: 1, granted: 1 });
    const purged = (await db.query('SELECT np_lgpd.purge_inactive_employee_biometrics() AS n')).rows[0].n;
    expect(Number(purged)).toBeGreaterThanOrEqual(1);
    expect(await state(f.employeeId)).toEqual({ active: false, templates: 0, pins: 0, granted: 0, revoked: 1 });
  });

  it('colaborador inativo não recebe novo consentimento, template ou PIN', async () => {
    const f = await createEmployee({ biometric: true });
    expect((await inactivateAsHr(f.employeeId)).error).toBeNull();
    const ref = (await db.query('SELECT organization_id, company_id FROM public.employees WHERE id = $1', [f.employeeId])).rows[0];
    await expect(db.query(
      `INSERT INTO public.biometric_consents (organization_id, company_id, employee_id, term_version, term_text_hash)
       VALUES ($1, $2, $3, 'LGPD-BIO-2026-v1', repeat('c', 64))`,
      [ref.organization_id, ref.company_id, f.employeeId],
    )).rejects.toThrow(/EMPLOYEE_INACTIVE/);
    await expect(db.query(
      `INSERT INTO public.employee_totem_pins (employee_id, organization_id, company_id, pin_hash, updated_by_user_id)
       VALUES ($1, $2, $3, 'scrypt$teste', $4)`,
      [f.employeeId, ref.organization_id, ref.company_id, hrUserId],
    )).rejects.toThrow(/EMPLOYEE_INACTIVE/);
  });

  it('concorrência: consentimento concedido durante o desligamento é recusado', async () => {
    const f = await createEmployee();
    const ref = (await db.query('SELECT organization_id, company_id FROM public.employees WHERE id = $1', [f.employeeId])).rows[0];
    const other = new pg.Client({ connectionString: DB_URL });
    await other.connect();
    try {
      await db.query('BEGIN');
      await db.query("UPDATE public.employees SET active = false, terminated_at = '2026-12-15' WHERE id = $1", [f.employeeId]);
      // A concessão concorrente espera o desligamento e reavalia a linha já inativa.
      const grant = other.query(
        `INSERT INTO public.biometric_consents (organization_id, company_id, employee_id, term_version, term_text_hash)
         VALUES ($1, $2, $3, 'LGPD-BIO-2026-v1', repeat('d', 64))`,
        [ref.organization_id, ref.company_id, f.employeeId],
      );
      const outcome = grant.then(() => 'ok', (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 300));
      await db.query('COMMIT');
      expect(await outcome).toMatch(/EMPLOYEE_INACTIVE/);
    } finally {
      await other.end();
    }
    expect(await state(f.employeeId)).toMatchObject({ active: false, granted: 0 });
  });

  it('invariante: nenhum colaborador inativo mantém consentimento ativo, template ou PIN', async () => {
    const { rows } = await db.query(`
      SELECT
        (SELECT count(*) FROM public.biometric_consents c JOIN public.employees e ON e.id = c.employee_id WHERE NOT e.active AND c.status = 'GRANTED') AS consents,
        (SELECT count(*) FROM public.employee_biometric_templates t JOIN public.employees e ON e.id = t.employee_id WHERE NOT e.active) AS templates,
        (SELECT count(*) FROM public.employee_totem_pins p JOIN public.employees e ON e.id = p.employee_id WHERE NOT e.active) AS pins`);
    expect(rows[0]).toEqual({ consents: '0', templates: '0', pins: '0' });
  });

  it('rotinas privadas não são executáveis por anon/authenticated/service_role', async () => {
    for (const fn of ['np_lgpd.purge_employee_biometrics(uuid,uuid,text)', 'np_lgpd.purge_inactive_employee_biometrics()', 'np_lgpd.on_employee_inactivated()', 'np_lgpd.require_active_employee()']) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const { rows } = await db.query("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, fn]);
        expect(rows[0].ok, `${role} ${fn}`).toBe(false);
      }
    }
  });
});
