import { withFiscalFixture, enrollFixture } from './fiscal-fixture';
import { exportCompanyAfd } from '@/infrastructure/repositories/fiscal-repository';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function createAuthedClient(
  email: string,
  password: string,
): Promise<{
  userId: string;
  client: SupabaseClient;
}> {
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (createErr || !created.user) {
    throw new Error(`createUser failed for ${email}: ${createErr?.message}`);
  }
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw new Error(signInErr.message);
  return { userId: created.user.id, client };
}

function makeValidCpf(seed: number): string {
  const base = String(100_000_000 + (seed % 899_999_999)).padStart(9, '0');
  const digits = Array.from(base, Number);
  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += digits[i]! * (10 - i);
  const r1 = (sum1 * 10) % 11;
  digits.push(r1 === 10 ? 0 : r1);
  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += digits[i]! * (11 - i);
  const r2 = (sum2 * 10) % 11;
  digits.push(r2 === 10 ? 0 : r2);
  return digits.join('');
}

function makeValidCnpj(seed: number): string {
  const root = String(10_000_000 + (seed % 89_999_999)).padStart(8, '0');
  const digits = Array.from(`${root}0001`, Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const r1 = digits.reduce((acc, d, i) => acc + d * w1[i]!, 0) % 11;
  digits.push(r1 < 2 ? 0 : 11 - r1);
  const r2 = digits.reduce((acc, d, i) => acc + d * w2[i]!, 0) % 11;
  digits.push(r2 < 2 ? 0 : 11 - r2);
  return digits.join('');
}

describe('Fase 2C Integration — Ferias Art. 130/134/143, Sobreaviso Art. 244 e Auditoria Fiscal', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 150_000) + 800_000;

  let orgId: string;
  let companyId: string;
  let branchId: string;
  let scheduleId: string;
  let hr: { userId: string; client: SupabaseClient; employeeId: string };
  let emp: { userId: string; client: SupabaseClient; employeeId: string };

  beforeAll(async () => {
    const { data: org, error: oErr } = await admin
      .from('organizations')
      .insert({ name: `Org 2C ${runTag}`, slug: `org-2c-${runTag}` })
      .select('id')
      .single();
    if (oErr || !org) throw new Error(oErr?.message);
    orgId = org.id;

    const { data: comp, error: cErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgId,
        legal_name: `Empresa 2C ${runTag} Ltda`,
        trade_name: 'Empresa 2C',
        cnpj: makeValidCnpj(seedBase + 1),
      })
      .select('id')
      .single();
    if (cErr || !comp) throw new Error(cErr?.message);
    companyId = comp.id;

    const { data: branch, error: bErr } = await admin
      .from('branches')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        name: 'Filial Municipal 2C',
        timezone: 'America/Sao_Paulo',
        geofence_mode: 'NONE',
      })
      .select('id')
      .single();
    if (bErr || !branch) throw new Error(bErr?.message);
    branchId = branch.id;

    const { data: sched, error: sErr } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgId,
        name: '5x2 2C',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
        config: { workDays: [1, 2, 3, 4, 5] },
      })
      .select('id')
      .single();
    if (sErr || !sched) throw new Error(sErr?.message);
    scheduleId = sched.id;

    const uHr = await createAuthedClient(`hr-2c-${runTag}@test.local`, 'TestPass123!');
    const uEmp = await createAuthedClient(`emp-2c-${runTag}@test.local`, 'TestPass123!');

    await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: uHr.userId, role: 'hr' },
      { organization_id: orgId, user_id: uEmp.userId, role: 'employee' },
    ]);

    const mkEmp = async (userId: string, name: string, cpfSeed: number) => {
      const { data, error } = await admin
        .from('employees')
        .insert({
          organization_id: orgId,
          company_id: companyId,
          branch_id: branchId,
          work_schedule_id: scheduleId,
          user_id: userId,
          full_name: name,
          cpf: makeValidCpf(cpfSeed),
          admission_date: '2025-01-10',
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(error?.message);
      return data.id;
    };

    hr = { ...uHr, employeeId: await mkEmp(uHr.userId, 'HR 2C', seedBase + 10) };
    emp = { ...uEmp, employeeId: await mkEmp(uEmp.userId, 'Emp 2C', seedBase + 11) };

    // Feriado municipal EXCLUSIVO da filial em 2027-04-07 (quarta-feira)
    const { error: hErr } = await hr.client.from('holidays').insert({
      organization_id: orgId,
      branch_id: branchId,
      holiday_date: '2027-04-07',
      name: 'Aniversario do Municipio',
    });
    if (hErr) throw new Error(hErr.message);
  });

  it('enforces Art. 134 §3º against branch holidays, dynamic Art. 143 abono cap, Art. 143 §1º consent flag and segregation of duties', async () => {
    // 1. Iniciar em 2027-04-05 (segunda) = 2 dias antes do feriado municipal da filial (2027-04-07) -> BLOQUEADO!
    const { error: holErr } = await emp.client.rpc('request_vacation', {
      p_acquisition_start: '2025-01-10',
      p_acquisition_end: '2026-01-09',
      p_start_date: '2027-04-05',
      p_end_date: '2027-04-19',
      p_entitled_days: 30,
      p_abono_pecuniario_days: 0,
    });
    expect(holErr?.message).toContain('VACATION_START_BEFORE_REST_FORBIDDEN');

    // 2. Direito reduzido para 24d (Art. 130) -> abono de 9d excede floor(24/3) = 8d -> BLOQUEADO!
    const { error: abonoErr } = await emp.client.rpc('request_vacation', {
      p_acquisition_start: '2025-01-10',
      p_acquisition_end: '2026-01-09',
      p_start_date: '2027-05-03', // segunda-feira limpa
      p_end_date: '2027-05-17',
      p_entitled_days: 24,
      p_abono_pecuniario_days: 9,
    });
    expect(abonoErr?.message).toContain('ABONO_EXCEEDS_ONE_THIRD');

    // 3. Pedido valido (16d + 8d abono = 24d) fora do prazo de 15d antes de 2026-01-09 -> exige consentimento da empresa
    const { data: vacReq, error: okErr } = await emp.client.rpc('request_vacation', {
      p_acquisition_start: '2025-01-10',
      p_acquisition_end: '2026-01-09',
      p_start_date: '2027-05-03',
      p_end_date: '2027-05-18',
      p_entitled_days: 24,
      p_abono_pecuniario_days: 8,
    });
    expect(okErr).toBeNull();
    expect(vacReq.days_count).toBe(16);
    expect(vacReq.abono_requires_employer_consent).toBe(true);

    const setOrganization = (active: boolean) =>
      admin.from('organizations').update({ active }).eq('id', orgId).select('active').single();
    expect((await setOrganization(false)).data?.active).toBe(false);
    try {
      const cancel = await emp.client.rpc('cancel_vacation_request', { p_vacation_id: vacReq.id });
      expect(cancel.error?.code).toBe('42501');
      const denied = await emp.client.rpc('request_vacation', {
        p_acquisition_start: '2025-01-10',
        p_acquisition_end: '2026-01-09',
        p_start_date: '2027-05-03',
        p_end_date: '2027-05-18',
        p_entitled_days: 24,
        p_abono_pecuniario_days: 8,
      });
      expect(denied.error?.message).toContain('EMPLOYEE_INACTIVE');
      const memberships = await hr.client
        .from('organization_members')
        .select('id')
        .eq('organization_id', orgId);
      expect(memberships.data).toEqual([]);
    } finally {
      expect((await setOrganization(true)).data?.active).toBe(true);
    }

    // HR aprova ferias do colaborador -> OK; DELETE bloqueado (42501)
    const { data: approved, error: appErr } = await hr.client.rpc('review_vacation_request', {
      p_vacation_id: vacReq.id,
      p_decision: 'APPROVED',
    });
    expect(appErr).toBeNull();
    expect(approved.status).toBe('APPROVED');

    const { error: delErr } = await admin.from('vacation_requests').delete().eq('id', vacReq.id);
    expect(delErr?.code).toBe('42501');

    // HR tenta auto-aprovar proprias ferias -> SELF_APPROVAL_FORBIDDEN
    const { data: hrVac } = await hr.client.rpc('request_vacation', {
      p_acquisition_start: '2025-01-10',
      p_acquisition_end: '2026-01-09',
      p_start_date: '2027-06-07', // segunda-feira
      p_end_date: '2027-06-21',
      p_entitled_days: 30,
      p_abono_pecuniario_days: 0,
    });
    const { error: selfErr } = await hr.client.rpc('review_vacation_request', {
      p_vacation_id: hrVac.id,
      p_decision: 'APPROVED',
    });
    expect(selfErr?.code).toBe('42501');
    expect(selfErr?.message).toContain('SELF_APPROVAL_FORBIDDEN');
  });

  it('enforces Art. 244 §2º 24h cap, work-shift non-overlap, on-call overlap and append-only fiscal_export_logs', async () => {
    // 1. Escala > 24h -> bloqueada pelo CHECK
    const { error: over24Err } = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      starts_at: '2026-12-19T08:00:00-03:00', // sabado
      ends_at: '2026-12-20T09:00:00-03:00', // 25 horas!
      created_by_user_id: hr.userId,
    });
    expect(over24Err).not.toBeNull();

    // 2. Sobreposicao com expediente normal (terca 08:00-17:00) -> ON_CALL_OVERLAPS_WORK_SHIFT
    const { error: workOverlapErr } = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      starts_at: '2026-12-15T15:00:00-03:00',
      ends_at: '2026-12-15T22:00:00-03:00',
      created_by_user_id: hr.userId,
    });
    expect(workOverlapErr?.message).toContain('ON_CALL_OVERLAPS_WORK_SHIFT');

    // 3. Escala valida fora do expediente (terca 18:00 -> quarta 07:00 = 13h) -> OK
    const { error: okShiftErr } = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      starts_at: '2026-12-15T18:00:00-03:00',
      ends_at: '2026-12-16T07:00:00-03:00',
      note: 'Plantao infra noturno',
      created_by_user_id: hr.userId,
    });
    expect(okShiftErr).toBeNull();

    // 4. Segunda escala sobreposta -> ON_CALL_OVERLAP
    const { error: dupShiftErr } = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      starts_at: '2026-12-15T22:00:00-03:00',
      ends_at: '2026-12-16T05:00:00-03:00',
      created_by_user_id: hr.userId,
    });
    expect(dupShiftErr?.message).toContain('ON_CALL_OVERLAP');

    // O log agora só admite o manifesto autenticado do servidor.
    const { error: logErr } = await hr.client
      .from('fiscal_export_logs')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        export_type: 'AFD',
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        record_count: 2,
        file_sha256: 'c'.repeat(64),
        exported_by_user_id: hr.userId,
      })
      .select('id')
      .single();
    expect(logErr?.code).toBe('42501');
  });

  it('exports over 1000 fiscal marks, validates detached CAdES and blocks delivery on audit failure', async () => {
    serverClient = hr.client;
    const params = {
      organizationId: orgId,
      companyId,
      userId: hr.userId,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    };
    const company = await admin.from('companies').select('cnpj').eq('id', companyId).single();
    await enrollFixture(admin, orgId, companyId, hr.userId);
    const initial = await hr.client
      .from('rep_fiscal_records')
      .select('kind')
      .eq('company_id', companyId)
      .order('nsr');
    expect(initial.data?.map((row) => row.kind)).toEqual([2, 5, 5]);
    const rows = Array.from({ length: 1002 }, (_, i) => ({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      branch_id: branchId,
      nsr: i + 4,
      punched_at:
        i === 1001
          ? '2026-12-01T03:00:00Z'
          : new Date(Date.parse('2026-11-30T10:00:00Z') + i * 60000).toISOString(),
      idempotency_key: randomUUID(),
      source: 'WEB',
      geofence_mode_applied: 'NONE',
      geofence_status: 'NOT_REQUIRED',
      integrity_hash: 'a'.repeat(64),
    }));
    expect((await admin.from('time_punches').insert(rows)).error).toBeNull();
    const zoneChange = await admin
      .from('branches')
      .update({ timezone: 'America/Campo_Grande' })
      .eq('id', branchId);
    expect(zoneChange.error).toBeNull();
    await withFiscalFixture(async (verify) => {
      const result = await exportCompanyAfd(params);
      expect(result).toBeTruthy();
      const text = verify(result!.archive, 'AFD5120221234567' + company.data!.cnpj + 'REP_P.txt');
      const lines = text.split('\r\n');
      expect(lines).toHaveLength(1005);
      expect(lines[1001]).toContain('2026-11-30T23:40:00-0300');
      expect(lines[1002]!.slice(-10)).toBe('0000010019');
      const log = await hr.client
        .from('fiscal_export_logs')
        .select('*')
        .eq('id', result!.auditId)
        .single();
      expect(log.data).toMatchObject({
        company_cnpj: company.data!.cnpj,
        file_sha256: result!.fileSha256,
        exported_by_user_id: hr.userId,
        record_count: 1001,
        layout_version: '004',
      });
      expect(log.data.signature_sha256).toHaveLength(64);
      const deleted = await admin.from('fiscal_export_logs').delete().eq('id', result!.auditId);
      expect(deleted.error?.code).toBe('42501');
      await expect(exportCompanyAfd({ ...params, userId: emp.userId })).rejects.toThrow(
        /Auditoria/,
      );
      const logs = await admin.from('fiscal_export_logs').select('id').eq('company_id', companyId);
      expect(logs.data).toHaveLength(1);
    });
  });
});
