import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyPunchIntegrityHash } from '@/domain/punch/integrity-hash';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

if (!ANON_KEY || !SERVICE_ROLE_KEY) {
  throw new Error('Defina NEXT_PUBLIC_SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY em .env.local');
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function createAuthedClient(email: string, password: string): Promise<{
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
  if (signInErr) {
    throw new Error(`signIn failed for ${email}: ${signInErr.message}`);
  }

  return { userId: created.user.id, client };
}

// Gera CPFs validos deterministas para testes de concorrencia
function makeValidCpf(seed: number): string {
  const base = String(100_000_000 + (seed % 899_999_999)).padStart(9, '0');
  const digits = Array.from(base, Number);

  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += digits[i]! * (10 - i);
  const r1 = (sum1 * 10) % 11;
  const d1 = r1 === 10 ? 0 : r1;
  digits.push(d1);

  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += digits[i]! * (11 - i);
  const r2 = (sum2 * 10) % 11;
  const d2 = r2 === 10 ? 0 : r2;
  digits.push(d2);

  return digits.join('');
}

// Gera CNPJs validos deterministas
function makeValidCnpj(seed: number): string {
  const root = String(10_000_000 + (seed % 89_999_999)).padStart(8, '0');
  const base = `${root}0001`;
  const digits = Array.from(base, Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

  const s1 = digits.reduce((acc, d, i) => acc + d * w1[i]!, 0);
  const r1 = s1 % 11;
  const d1 = r1 < 2 ? 0 : 11 - r1;
  digits.push(d1);

  const s2 = digits.reduce((acc, d, i) => acc + d * w2[i]!, 0);
  const r2 = s2 % 11;
  const d2 = r2 < 2 ? 0 : 11 - r2;
  digits.push(d2);

  return digits.join('');
}

// Aproximacao de deslocamento em metros para norte a partir de latitude base (-23.561414, -46.655881)
// 1 grau de latitude ~ 111.195 metros
const BASE_LAT = -23.561414;
const BASE_LNG = -46.655881;
function latOffsetMeters(metersNorth: number): number {
  return BASE_LAT + metersNorth / 111_195;
}

describe('Supabase Local Integration — Invariantes, RLS, NSR e Geofencing', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 500_000) + 100_000;

  let orgAId: string;
  let orgBId: string;
  let companyAId: string;
  let companyBId: string;
  let branchAStrictId: string;
  let branchAAuditId: string;
  let branchANoneId: string;
  let branchBStrictId: string;
  let scheduleAId: string;
  let scheduleBId: string;

  let hrA: { userId: string; client: SupabaseClient };
  let empAStrict: { userId: string; client: SupabaseClient; employeeId: string };
  let empAAudit: { userId: string; client: SupabaseClient; employeeId: string };
  let empANone: { userId: string; client: SupabaseClient; employeeId: string };
  let empB: { userId: string; client: SupabaseClient; employeeId: string };
  let multiOrgUser: { userId: string; client: SupabaseClient };

  beforeAll(async () => {
    // 1. Criar Org A e Org B isoladas para esta execucao
    const { data: orgA, error: e1 } = await admin
      .from('organizations')
      .insert({ name: `Org A ${runTag}`, slug: `org-a-${runTag}` })
      .select('id')
      .single();
    if (e1 || !orgA) throw new Error(`Org A: ${e1?.message}`);
    orgAId = orgA.id;

    const { data: orgB, error: e2 } = await admin
      .from('organizations')
      .insert({ name: `Org B ${runTag}`, slug: `org-b-${runTag}` })
      .select('id')
      .single();
    if (e2 || !orgB) throw new Error(`Org B: ${e2?.message}`);
    orgBId = orgB.id;

    // 2. Empresas
    const { data: compA, error: c1 } = await admin
      .from('companies')
      .insert({
        organization_id: orgAId,
        legal_name: `Empresa A ${runTag} Ltda`,
        trade_name: 'Empresa A',
        cnpj: makeValidCnpj(seedBase + 1),
      })
      .select('id')
      .single();
    if (c1 || !compA) throw new Error(`Comp A: ${c1?.message}`);
    companyAId = compA.id;

    const { data: compB, error: c2 } = await admin
      .from('companies')
      .insert({
        organization_id: orgBId,
        legal_name: `Empresa B ${runTag} Ltda`,
        trade_name: 'Empresa B',
        cnpj: makeValidCnpj(seedBase + 2),
      })
      .select('id')
      .single();
    if (c2 || !compB) throw new Error(`Comp B: ${c2?.message}`);
    companyBId = compB.id;

    // 3. Filiais
    const { data: bStrict, error: b1 } = await admin
      .from('branches')
      .insert({
        organization_id: orgAId,
        company_id: companyAId,
        name: 'Matriz STRICT',
        latitude: BASE_LAT,
        longitude: BASE_LNG,
        geofence_radius_meters: 100,
        geofence_mode: 'STRICT',
      })
      .select('id')
      .single();
    if (b1 || !bStrict) throw new Error(`Branch strict: ${b1?.message}`);
    branchAStrictId = bStrict.id;

    const { data: bAudit, error: b2 } = await admin
      .from('branches')
      .insert({
        organization_id: orgAId,
        company_id: companyAId,
        name: 'Filial AUDIT',
        latitude: BASE_LAT,
        longitude: BASE_LNG,
        geofence_radius_meters: 100,
        geofence_mode: 'AUDIT',
      })
      .select('id')
      .single();
    if (b2 || !bAudit) throw new Error(`Branch audit: ${b2?.message}`);
    branchAAuditId = bAudit.id;

    const { data: bNone, error: b3 } = await admin
      .from('branches')
      .insert({
        organization_id: orgAId,
        company_id: companyAId,
        name: 'Remoto NONE',
        latitude: null,
        longitude: null,
        geofence_radius_meters: null,
        geofence_mode: 'NONE',
      })
      .select('id')
      .single();
    if (b3 || !bNone) throw new Error(`Branch none: ${b3?.message}`);
    branchANoneId = bNone.id;

    const { data: bB, error: b4 } = await admin
      .from('branches')
      .insert({
        organization_id: orgBId,
        company_id: companyBId,
        name: 'Matriz Org B',
        latitude: BASE_LAT,
        longitude: BASE_LNG,
        geofence_radius_meters: 100,
        geofence_mode: 'STRICT',
      })
      .select('id')
      .single();
    if (b4 || !bB) throw new Error(`Branch B: ${b4?.message}`);
    branchBStrictId = bB.id;

    // 4. Escalas
    const { data: schA, error: s1 } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgAId,
        name: '5x2 Padrao A',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
      })
      .select('id')
      .single();
    if (s1 || !schA) throw new Error(`Schedule A: ${s1?.message}`);
    scheduleAId = schA.id;

    const { data: schB, error: s2 } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgBId,
        name: '5x2 Padrao B',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
      })
      .select('id')
      .single();
    if (s2 || !schB) throw new Error(`Schedule B: ${s2?.message}`);
    scheduleBId = schB.id;

    // 5. Usuarios & membros & colaboradores
    hrA = await createAuthedClient(`hr-a-${runTag}@test.local`, 'TestPass123!');
    const uStrict = await createAuthedClient(`emp-strict-${runTag}@test.local`, 'TestPass123!');
    const uAudit = await createAuthedClient(`emp-audit-${runTag}@test.local`, 'TestPass123!');
    const uNone = await createAuthedClient(`emp-none-${runTag}@test.local`, 'TestPass123!');
    const uB = await createAuthedClient(`emp-b-${runTag}@test.local`, 'TestPass123!');
    multiOrgUser = await createAuthedClient(`multi-${runTag}@test.local`, 'TestPass123!');

    await admin.from('organization_members').insert([
      { organization_id: orgAId, user_id: hrA.userId, role: 'hr' },
      { organization_id: orgAId, user_id: uStrict.userId, role: 'employee' },
      { organization_id: orgAId, user_id: uAudit.userId, role: 'employee' },
      { organization_id: orgAId, user_id: uNone.userId, role: 'employee' },
      { organization_id: orgBId, user_id: uB.userId, role: 'employee' },
      { organization_id: orgAId, user_id: multiOrgUser.userId, role: 'employee' },
      { organization_id: orgBId, user_id: multiOrgUser.userId, role: 'employee' },
    ]);

    const insertEmp = async (params: {
      orgId: string;
      compId: string;
      branchId: string;
      schedId: string;
      userId: string | null;
      name: string;
      cpfSeed: number;
    }) => {
      const { data, error } = await admin
        .from('employees')
        .insert({
          organization_id: params.orgId,
          company_id: params.compId,
          branch_id: params.branchId,
          work_schedule_id: params.schedId,
          user_id: params.userId,
          full_name: params.name,
          cpf: makeValidCpf(params.cpfSeed),
          admission_date: '2026-01-10',
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`Employee ${params.name}: ${error?.message}`);
      return data.id;
    };

    const empStrictId = await insertEmp({
      orgId: orgAId,
      compId: companyAId,
      branchId: branchAStrictId,
      schedId: scheduleAId,
      userId: uStrict.userId,
      name: 'Emp Strict',
      cpfSeed: seedBase + 10,
    });
    empAStrict = { ...uStrict, employeeId: empStrictId };

    const empAuditId = await insertEmp({
      orgId: orgAId,
      compId: companyAId,
      branchId: branchAAuditId,
      schedId: scheduleAId,
      userId: uAudit.userId,
      name: 'Emp Audit',
      cpfSeed: seedBase + 11,
    });
    empAAudit = { ...uAudit, employeeId: empAuditId };

    const empNoneId = await insertEmp({
      orgId: orgAId,
      compId: companyAId,
      branchId: branchANoneId,
      schedId: scheduleAId,
      userId: uNone.userId,
      name: 'Emp None',
      cpfSeed: seedBase + 12,
    });
    empANone = { ...uNone, employeeId: empNoneId };

    const empBId = await insertEmp({
      orgId: orgBId,
      compId: companyBId,
      branchId: branchBStrictId,
      schedId: scheduleBId,
      userId: uB.userId,
      name: 'Emp Org B',
      cpfSeed: seedBase + 13,
    });
    empB = { ...uB, employeeId: empBId };

    await insertEmp({
      orgId: orgAId,
      compId: companyAId,
      branchId: branchANoneId,
      schedId: scheduleAId,
      userId: multiOrgUser.userId,
      name: 'Multi Org Emp A',
      cpfSeed: seedBase + 14,
    });

    await insertEmp({
      orgId: orgBId,
      compId: companyBId,
      branchId: branchBStrictId,
      schedId: scheduleBId,
      userId: multiOrgUser.userId,
      name: 'Multi Org Emp B',
      cpfSeed: seedBase + 15,
    });
  });

  it('enforces cross-tenant composite FKs, SQL CPF/CNPJ checks, geofence override trigger and rehire partial index', async () => {
    // 1. FK composta impede vincular colaborador da Org A a filial da Org B
    const { error: fkErr } = await admin.from('employees').insert({
      organization_id: orgAId,
      company_id: companyAId,
      branch_id: branchBStrictId,
      work_schedule_id: scheduleAId,
      user_id: null,
      full_name: 'Cross Tenant Invalid',
      cpf: makeValidCpf(seedBase + 50),
      admission_date: '2026-01-10',
    });
    expect(fkErr).not.toBeNull();

    // 2. CPF invalido bloqueado pelo CHECK
    const { error: cpfErr } = await admin.from('employees').insert({
      organization_id: orgAId,
      company_id: companyAId,
      branch_id: branchAStrictId,
      work_schedule_id: scheduleAId,
      user_id: null,
      full_name: 'Bad CPF',
      cpf: '11111111111',
      admission_date: '2026-01-10',
    });
    expect(cpfErr).not.toBeNull();

    // 3. Trigger bloqueia geofence_mode_override = 'STRICT' em filial sem coordenadas
    const { error: geoErr } = await admin.from('employees').insert({
      organization_id: orgAId,
      company_id: companyAId,
      branch_id: branchANoneId,
      work_schedule_id: scheduleAId,
      user_id: null,
      full_name: 'Bad Geofence Override',
      cpf: makeValidCpf(seedBase + 51),
      admission_date: '2026-01-10',
      geofence_mode_override: 'STRICT',
    });
    expect(geoErr?.message).toContain('BRANCH_GEOFENCE_NOT_CONFIGURED');

    // 4. Recontratacao com mesmo CPF na mesma empresa apos desligamento (active = false)
    const rehireCpf = makeValidCpf(seedBase + 52);
    const { data: firstHire, error: hireErr } = await admin
      .from('employees')
      .insert({
        organization_id: orgAId,
        company_id: companyAId,
        branch_id: branchAStrictId,
        work_schedule_id: scheduleAId,
        user_id: null,
        full_name: 'Colaborador Recontratado',
        cpf: rehireCpf,
        admission_date: '2026-01-10',
      })
      .select('id')
      .single();
    expect(hireErr).toBeNull();

    await admin
      .from('employees')
      .update({ active: false, terminated_at: '2026-05-01' })
      .eq('id', firstHire!.id);

    const { error: rehireErr } = await admin.from('employees').insert({
      organization_id: orgAId,
      company_id: companyAId,
      branch_id: branchAStrictId,
      work_schedule_id: scheduleAId,
      user_id: null,
      full_name: 'Colaborador Recontratado (2o vinculo)',
      cpf: rehireCpf,
      admission_date: '2026-08-01',
    });
    expect(rehireErr).toBeNull();
  });

  it('enforces multi-tenant RLS isolation between Org A and Org B and between HR and employee', async () => {
    const { data: hrCompanies } = await hrA.client.from('companies').select('id');
    expect(hrCompanies?.map((c) => c.id)).toEqual([companyAId]);

    const { data: empProfiles } = await empAStrict.client.from('employees').select('id');
    expect(empProfiles?.map((e) => e.id)).toEqual([empAStrict.employeeId]);

    // HR da Org A nao pode inserir filial na Org B
    const { error: crossInsertErr } = await hrA.client.from('branches').insert({
      organization_id: orgBId,
      company_id: companyBId,
      name: 'Invasao Org B',
      geofence_mode: 'NONE',
    });
    expect(crossInsertErr).not.toBeNull();
  });

  it('denies anonymous access and isolates writes even for a dual-tenant HR user', async () => {
    const guest = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    expect((await guest.from('employees').select('id')).error?.code).toBe('42501');
    expect((await guest.rpc('is_org_member', { p_org_id: orgAId })).error?.code).toBe('42501');
    const both = await createAuthedClient(`dual-hr-${runTag}@test.local`, 'TestPass123!');
    expect((await admin.from('organization_members').insert([orgAId, orgBId].map(organization_id =>
      ({ organization_id, user_id: both.userId, role: 'hr' })))).error).toBeNull();
    const visible = await both.client.from('organizations').select('id');
    expect(visible.data?.map(row => row.id).sort()).toEqual([orgAId, orgBId].sort());
    const move = await both.client.from('companies').update({ organization_id: orgBId }).eq('id', companyAId);
    expect(move.error?.code).toBe('42501');
    const other = await hrA.client.from('employees').update({ full_name: 'Teste' })
      .eq('id', empB.employeeId).select('id');
    expect(other.data).toEqual([]);
    const calendar = await hrA.client.rpc('is_rest_or_holiday_for_employee', {
      p_employee_id: empB.employeeId, p_check_date: '2026-12-13',
    });
    expect(calendar.data).toBe(false);
  });

  it('validates STRICT geofencing with 50m GPS accuracy cap, AUDIT, NONE and log_rejected_punch_attempt + rate limit', async () => {
    // 1. STRICT sem GPS -> LOCATION_REQUIRED (nao consome NSR)
    const { error: noLocErr } = await empAStrict.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: null,
      p_longitude: null,
      p_accuracy_meters: null,
    });
    expect(noLocErr?.message).toContain('LOCATION_REQUIRED');

    // 2. STRICT a ~180m com raio 100m e accuracy 120m (teto 50m -> effective ~130m > 100m) -> OUT_OF_GEOFENCE
    const { error: outErr } = await empAStrict.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: latOffsetMeters(180),
      p_longitude: BASE_LNG,
      p_accuracy_meters: 120,
    });
    expect(outErr?.message).toContain('OUT_OF_GEOFENCE');

    // 3. log_rejected_punch_attempt grava bloqueio real derivando de auth.uid(), bloqueia forja e aplica rate limit
    const { data: forgedLog } = await empAStrict.client.rpc('log_rejected_punch_attempt', {
      p_source: 'WEB',
      p_latitude: BASE_LAT, // dentro da cerca -> NAO pode gravar log!
      p_longitude: BASE_LNG,
      p_accuracy_meters: 10,
    });
    expect(forgedLog).toBeNull();

    const { data: realLogId, error: logErr } = await empAStrict.client.rpc(
      'log_rejected_punch_attempt',
      {
        p_source: 'WEB',
        p_latitude: latOffsetMeters(180),
        p_longitude: BASE_LNG,
        p_accuracy_meters: 120,
      },
    );
    expect(logErr).toBeNull();
    expect(realLogId).toBeTruthy();

    // Segunda chamada imediata (< 10s) sofre rate limit -> retorna null
    const { data: rateLimited } = await empAStrict.client.rpc('log_rejected_punch_attempt', {
      p_source: 'WEB',
      p_latitude: latOffsetMeters(180),
      p_longitude: BASE_LNG,
      p_accuracy_meters: 120,
    });
    expect(rateLimited).toBeNull();

    // HR enxerga a tentativa recusada; employee nao enxerga diretamente
    const { data: hrLogs } = await hrA.client
      .from('punch_rejected_attempts')
      .select('id, reason, distance_meters, effective_distance_meters')
      .eq('id', realLogId);
    expect(hrLogs).toHaveLength(1);
    expect(hrLogs![0]!.reason).toBe('OUT_OF_GEOFENCE');
    expect(hrLogs![0]!.distance_meters).toBeGreaterThanOrEqual(175);
    expect(hrLogs![0]!.effective_distance_meters).toBe(hrLogs![0]!.distance_meters! - 50);

    const { data: empLogs } = await empAStrict.client
      .from('punch_rejected_attempts')
      .select('id');
    expect(empLogs).toEqual([]);

    // 4. STRICT a ~130m com raio 100m e accuracy 40m (effective ~90m <= 100m) -> aceita como INSIDE e grava distancia real ~130m!
    const idempKey = randomUUID();
    const { data: strictOk, error: strictOkErr } = await empAStrict.client.rpc('register_punch', {
      p_idempotency_key: idempKey,
      p_source: 'WEB',
      p_punch_type: 'IN',
      p_latitude: latOffsetMeters(130),
      p_longitude: BASE_LNG,
      p_accuracy_meters: 40,
    });
    expect(strictOkErr).toBeNull();
    expect(strictOk.nsr).toBe(1); // Nenhuma tentativa recusada acima consumiu NSR!
    expect(strictOk.geofence_status).toBe('INSIDE');
    expect(strictOk.distance_meters).toBeGreaterThanOrEqual(125);
    expect(strictOk.distance_meters).toBeLessThanOrEqual(135);

    // 5. Idempotencia devolve mesmo NSR sem incrementar
    const { data: replay, error: replayErr } = await empAStrict.client.rpc('register_punch', {
      p_idempotency_key: idempKey,
      p_source: 'WEB',
      p_punch_type: 'IN',
      p_latitude: latOffsetMeters(130),
      p_longitude: BASE_LNG,
      p_accuracy_meters: 40,
    });
    expect(replayErr).toBeNull();
    expect(replay.id).toBe(strictOk.id);
    expect(replay.nsr).toBe(1);
    expect(replay.idempotent_replay).toBe(true);

    // 6. Debounce 60s com novo idempotency_key rejeita com PUNCH_TOO_SOON sem consumir NSR
    const { error: debounceErr } = await empAStrict.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: BASE_LAT,
      p_longitude: BASE_LNG,
      p_accuracy_meters: 5,
    });
    expect(debounceErr?.message).toContain('PUNCH_TOO_SOON');

    // 7. AUDIT fora do raio grava OUT_OF_RANGE e pega NSR 2 (sem buraco!)
    const { data: auditPunch, error: auditErr } = await empAAudit.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'MOBILE',
      p_latitude: latOffsetMeters(350),
      p_longitude: BASE_LNG,
      p_accuracy_meters: 10,
    });
    expect(auditErr).toBeNull();
    expect(auditPunch.nsr).toBe(2);
    expect(auditPunch.geofence_status).toBe('OUT_OF_RANGE');
    expect(auditPunch.distance_meters).toBeGreaterThanOrEqual(340);

    // 8. NONE sem GPS grava NOT_REQUIRED e pega NSR 3
    const { data: nonePunch, error: noneErr } = await empANone.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: null,
      p_longitude: null,
    });
    expect(noneErr).toBeNull();
    expect(nonePunch.nsr).toBe(3);
    expect(nonePunch.geofence_status).toBe('NOT_REQUIRED');

    // 9. Paridade 1:1 de integrity_hash Postgres <-> TypeScript (tanto no receipt quanto via SELECT na tabela)
    expect(
      verifyPunchIntegrityHash(
        {
          organizationId: strictOk.organization_id,
          companyId: strictOk.company_id,
          nsr: strictOk.nsr,
          employeeId: strictOk.employee_id,
          employeeCpf: strictOk.employee_cpf,
          punchedAtUtc: strictOk.punched_at,
          punchType: strictOk.punch_type,
          geofenceStatus: strictOk.geofence_status,
        },
        strictOk.integrity_hash,
      ),
    ).toBe(true);

    const { data: dbRow } = await hrA.client
      .from('time_punches')
      .select('*')
      .eq('id', strictOk.id)
      .single();
    expect(dbRow).not.toBeNull();
    expect(
      verifyPunchIntegrityHash(
        {
          organizationId: dbRow!.organization_id,
          companyId: dbRow!.company_id,
          nsr: dbRow!.nsr,
          employeeId: dbRow!.employee_id,
          employeeCpf: strictOk.employee_cpf,
          punchedAtUtc: dbRow!.punched_at,
          punchType: dbRow!.punch_type,
          geofenceStatus: dbRow!.geofence_status,
        },
        dbRow!.integrity_hash,
      ),
    ).toBe(true);
  });

  it('physically blocks direct INSERT, UPDATE and DELETE on time_punches (Portaria 671 / 42501)', async () => {
    // INSERT direto via usuario autenticado falha
    const { error: directInsertErr } = await empAStrict.client.from('time_punches').insert({
      organization_id: orgAId,
      company_id: companyAId,
      branch_id: branchAStrictId,
      employee_id: empAStrict.employeeId,
      nsr: 999999,
      source: 'WEB',
      idempotency_key: randomUUID(),
      geofence_mode_applied: 'STRICT',
      geofence_status: 'INSIDE',
      integrity_hash: '0'.repeat(64),
    });
    expect(directInsertErr).not.toBeNull();

    // Buscar uma batida existente e tentar UPDATE e DELETE ate com service_role -> trigger 42501 bloqueia!
    const { data: existing } = await admin
      .from('time_punches')
      .select('id')
      .eq('company_id', companyAId)
      .limit(1)
      .single();
    expect(existing).not.toBeNull();

    const { error: updateErr } = await admin
      .from('time_punches')
      .update({ punch_type: 'OUT' })
      .eq('id', existing!.id);
    expect(updateErr?.code).toBe('42501');
    expect(updateErr?.message).toContain('append-only');

    const { error: deleteErr } = await admin
      .from('time_punches')
      .delete()
      .eq('id', existing!.id);
    expect(deleteErr?.code).toBe('42501');
    expect(deleteErr?.message).toContain('append-only');
  });

  it('rejects AMBIGUOUS_EMPLOYMENT for multi-org users without p_organization_id and succeeds when disambiguated', async () => {
    const { error: ambigErr } = await multiOrgUser.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: BASE_LAT,
      p_longitude: BASE_LNG,
      p_accuracy_meters: 5,
    });
    expect(ambigErr?.message).toContain('AMBIGUOUS_EMPLOYMENT');

    const { data: disambig, error: okErr } = await multiOrgUser.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_organization_id: orgBId,
      p_latitude: BASE_LAT,
      p_longitude: BASE_LNG,
      p_accuracy_meters: 5,
    });
    expect(okErr).toBeNull();
    expect(disambig.organization_id).toBe(orgBId);
    expect(disambig.nsr).toBe(1); // Empresa B inicia sua propria sequencia em 1
  });

  it('generates contiguous gap-free NSRs (1..10) under 10 parallel register_punch calls on the same company', async () => {
    // Criar uma empresa limpa para medir 1..10 exatos sob concorrencia real
    const { data: concCompany, error: ccErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgAId,
        legal_name: `Concorrencia ${runTag} Ltda`,
        trade_name: 'Concorrencia',
        cnpj: makeValidCnpj(seedBase + 99),
      })
      .select('id')
      .single();
    if (ccErr || !concCompany) throw new Error(ccErr?.message);

    const { data: concBranch, error: cbErr } = await admin
      .from('branches')
      .insert({
        organization_id: orgAId,
        company_id: concCompany.id,
        name: 'Filial Concorrencia',
        geofence_mode: 'NONE',
      })
      .select('id')
      .single();
    if (cbErr || !concBranch) throw new Error(cbErr?.message);

    const parallelClients: SupabaseClient[] = [];
    for (let i = 0; i < 10; i++) {
      const u = await createAuthedClient(`conc-${i}-${runTag}@test.local`, 'TestPass123!');
      await admin.from('organization_members').insert({
        organization_id: orgAId,
        user_id: u.userId,
        role: 'employee',
      });
      await admin.from('employees').insert({
        organization_id: orgAId,
        company_id: concCompany.id,
        branch_id: concBranch.id,
        work_schedule_id: scheduleAId,
        user_id: u.userId,
        full_name: `Parallel Emp ${i}`,
        cpf: makeValidCpf(seedBase + 200 + i),
        admission_date: '2026-01-10',
      });
      parallelClients.push(u.client);
    }

    // Dispara 10 register_punch simultaneamente
    const responses = await Promise.all(
      parallelClients.map((client) =>
        client.rpc('register_punch', {
          p_idempotency_key: randomUUID(),
          p_source: 'WEB',
        }),
      ),
    );

    for (const res of responses) {
      expect(res.error).toBeNull();
    }

    const nsrs = responses.map((r) => Number(r.data.nsr)).sort((a, b) => a - b);
    expect(nsrs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // Batida em empresa B (empB) segue independente na sequencia de B (NSR 2)
    const { data: bPunch, error: bErr } = await empB.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
      p_latitude: BASE_LAT,
      p_longitude: BASE_LNG,
      p_accuracy_meters: 5,
    });
    expect(bErr).toBeNull();
    expect(bPunch.nsr).toBe(2);
  });
});
