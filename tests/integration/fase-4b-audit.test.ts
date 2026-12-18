import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

// service_role apenas para montar o cenário e provar a imutabilidade mesmo para ele.
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

type Authed = { userId: string; client: SupabaseClient; requestId: string };

async function authed(email: string): Promise<Authed> {
  const password = 'TestPass123!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const requestId = `it-4b-${randomUUID()}`;
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { 'x-request-id': requestId } },
  });
  const { error: signErr } = await client.auth.signInWithPassword({ email, password });
  if (signErr) throw new Error(signErr.message);
  return { userId: data.user.id, client, requestId };
}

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

async function one(promise: PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const { data, error } = await promise;
  if (error || !data) throw new Error(error?.message ?? 'vazio');
  return data as { id: string };
}

describe('Fase 4B Integration — Trilha de auditoria append-only, RPCs e health_ping', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId: string;
  let otherOrgId: string;
  let companyId: string;
  let otherCompanyId: string;
  let branchId: string;
  let employeeId: string;
  let hr: Authed;
  let emp: Authed;
  let outsider: Authed;

  async function eventsFor(eventType: string, client: SupabaseClient = admin) {
    const { data, error } = await client
      .from('security_audit_events')
      .select('*')
      .eq('organization_id', orgId)
      .eq('event_type', eventType)
      .order('occurred_at', { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  beforeAll(async () => {
    orgId = (await one(admin.from('organizations').insert({ name: `Org 4B ${tag}`, slug: `org-4b-${tag}` }).select('id').single())).id;
    otherOrgId = (await one(admin.from('organizations').insert({ name: `Org 4B out ${tag}`, slug: `org-4b-out-${tag}` }).select('id').single())).id;
    companyId = (
      await one(
        admin
          .from('companies')
          .insert({ organization_id: orgId, legal_name: `Empresa 4B ${tag}`, trade_name: 'Empresa 4B', cnpj: cnpjFrom(seed), time_bank_policy: 'NONE' })
          .select('id')
          .single(),
      )
    ).id;
    otherCompanyId = (
      await one(
        admin
          .from('companies')
          .insert({ organization_id: otherOrgId, legal_name: `Outra 4B ${tag}`, trade_name: 'Outra 4B', cnpj: cnpjFrom(seed + 1) })
          .select('id')
          .single(),
      )
    ).id;
    branchId = (
      await one(
        admin.from('branches').insert({ organization_id: orgId, company_id: companyId, name: 'Matriz 4B', geofence_mode: 'NONE' }).select('id').single(),
      )
    ).id;
    const scheduleId = (
      await one(
        admin
          .from('work_schedules')
          .insert({ organization_id: orgId, name: '5x2 4B', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60, entry_time: '08:00:00', exit_time: '17:00:00' })
          .select('id')
          .single(),
      )
    ).id;

    hr = await authed(`hr-4b-${tag}@test.local`);
    emp = await authed(`emp-4b-${tag}@test.local`);
    outsider = await authed(`out-4b-${tag}@test.local`);
    const { error: memErr } = await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: orgId, user_id: emp.userId, role: 'employee' },
      { organization_id: otherOrgId, user_id: outsider.userId, role: 'hr' },
    ]);
    if (memErr) throw new Error(memErr.message);

    employeeId = (
      await one(
        admin
          .from('employees')
          .insert({
            organization_id: orgId,
            company_id: companyId,
            branch_id: branchId,
            work_schedule_id: scheduleId,
            user_id: emp.userId,
            full_name: 'Colaborador 4B',
            cpf: cpfFrom(seed + 7),
            admission_date: '2025-01-10',
          })
          .select('id')
          .single(),
      )
    ).id;
  });

  it('health_ping responde ao cliente anônimo (sem sessão e sem service_role)', async () => {
    const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await anon.rpc('health_ping');
    expect(error).toBeNull();
    expect(data).toBe(true);
  });

  it('membros adicionados por operação ficam com ator nulo (Sistema/operação)', async () => {
    const added = await eventsFor('MEMBER_ADDED');
    expect(added).toHaveLength(2);
    expect(added.every((e) => e.actor_user_id === null && e.request_id === null)).toBe(true);
    expect(added.map((e) => (e.metadata as { role: string }).role).sort()).toEqual(['employee', 'hr']);
  });

  it('totem: criação, PIN e revogação geram eventos com ator, request_id e sem segredos', async () => {
    const { data: created, error } = await hr.client.rpc('create_totem_device', {
      p_branch_id: branchId,
      p_device_key_hash: randomUUID().replace(/-/g, '').padEnd(64, 'a'),
      p_name: 'Totem 4B',
      p_totp_secret_encrypted: 'cifrado-de-teste',
    });
    expect(error).toBeNull();
    const deviceId = (created as { device_id?: string; id?: string }).device_id ?? (created as { id: string }).id;

    const pinHash = `scrypt$${'f'.repeat(48)}`;
    const { error: pinErr } = await hr.client.rpc('set_employee_totem_pin', {
      p_employee_id: employeeId,
      p_organization_id: orgId,
      p_pin_hash: pinHash,
    });
    expect(pinErr).toBeNull();

    const { error: revokeErr } = await hr.client.rpc('revoke_totem_device', { p_device_id: deviceId });
    expect(revokeErr).toBeNull();

    const [createdEv] = await eventsFor('TOTEM_CREATED');
    expect(createdEv).toMatchObject({
      actor_user_id: hr.userId,
      request_id: hr.requestId,
      company_id: companyId,
      target_id: deviceId,
      metadata: { name: 'Totem 4B', branch_id: branchId },
    });
    expect(JSON.stringify(createdEv)).not.toContain('cifrado-de-teste');

    const [pinEv] = await eventsFor('TOTEM_PIN_SET');
    expect(pinEv).toMatchObject({ actor_user_id: hr.userId, target_id: employeeId });
    expect(JSON.stringify(pinEv)).not.toContain(pinHash);

    expect(await eventsFor('TOTEM_REVOKED')).toHaveLength(1);
  });

  it('política de banco de horas e consentimento LGPD (concessão/revogação) são auditados', async () => {
    const { error: updErr } = await hr.client.from('companies').update({ time_bank_policy: 'BANK_6M' }).eq('id', companyId);
    expect(updErr).toBeNull();
    const [policy] = await eventsFor('TIME_BANK_POLICY_CHANGED');
    expect(policy).toMatchObject({ actor_user_id: hr.userId, metadata: { from: 'NONE', to: 'BANK_6M' } });

    const { error: grantErr } = await emp.client.rpc('grant_biometric_consent', {
      p_organization_id: orgId,
      p_term_version: 'v1-4b',
      p_term_text_hash: 'a'.repeat(64),
    });
    expect(grantErr).toBeNull();
    const { error: revokeErr } = await hr.client.rpc('revoke_biometric_consent', {
      p_employee_id: employeeId,
      p_organization_id: orgId,
      p_reason: 'Teste 4B',
    });
    expect(revokeErr).toBeNull();

    const [granted] = await eventsFor('LGPD_CONSENT_GRANTED');
    const [revoked] = await eventsFor('LGPD_CONSENT_REVOKED');
    expect(granted).toMatchObject({ actor_user_id: emp.userId, metadata: { employee_id: employeeId, term_version: 'v1-4b' } });
    expect(revoked).toMatchObject({ actor_user_id: hr.userId, metadata: { employee_id: employeeId } });
  });

  it('espelho fechado (inserção) gera TIMESHEET_CLOSED', async () => {
    const { error } = await admin.from('monthly_timesheets').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: employeeId,
      reference_month: '2026-10',
      period_start: '2026-10-01',
      period_end: '2026-10-31',
      time_bank_policy_applied: 'BANK_6M',
      snapshot_json: {},
      totals_json: {},
      timesheet_hash: 'b'.repeat(64),
      closed_by_user_id: hr.userId,
    });
    expect(error).toBeNull();
    const [closed] = await eventsFor('TIMESHEET_CLOSED');
    expect(closed).toMatchObject({ metadata: { employee_id: employeeId, reference_month: '2026-10' } });
  });

  it('log_payroll_export: RH registra; colaborador, outra organização e entrada inválida são recusados', async () => {
    const base = {
      p_organization_id: orgId,
      p_company_id: companyId,
      p_reference_month: '2026-10',
      p_branch_id: branchId,
      p_format: 'xlsx',
      p_row_count: 3,
      p_file_sha256: 'b'.repeat(64),
      p_byte_size: 2048,
    };
    const ok = await hr.client.rpc('log_payroll_export', base);
    expect(ok.error).toBeNull();
    expect(typeof ok.data).toBe('string');
    const [ev] = await eventsFor('PAYROLL_EXPORTED');
    expect(ev).toMatchObject({
      id: ok.data,
      actor_user_id: hr.userId,
      request_id: hr.requestId,
      metadata: {
        format: 'xlsx', row_count: 3, reference_month: '2026-10', branch_id: branchId,
        file_sha256: 'b'.repeat(64), byte_size: 2048,
      },
    });

    const denied = await emp.client.rpc('log_payroll_export', base);
    expect(denied.error?.code).toBe('42501');
    const foreign = await hr.client.rpc('log_payroll_export', { ...base, p_company_id: otherCompanyId });
    expect(foreign.error?.message).toContain('COMPANY_NOT_FOUND');
    const invalid = await hr.client.rpc('log_payroll_export', { ...base, p_format: 'pdf' });
    expect(invalid.error?.code).toBe('22023');
    const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    expect((await anon.rpc('log_payroll_export', base)).error).not.toBeNull();
  });

  it('RLS: só owner/admin/hr da própria organização leem a trilha', async () => {
    const own = await hr.client.from('security_audit_events').select('id').eq('organization_id', orgId);
    expect(own.error).toBeNull();
    expect((own.data ?? []).length).toBeGreaterThan(5);

    const employee = await emp.client.from('security_audit_events').select('id').eq('organization_id', orgId);
    expect(employee.data ?? []).toEqual([]);
    const other = await outsider.client.from('security_audit_events').select('id').eq('organization_id', orgId);
    expect(other.data ?? []).toEqual([]);
  });

  it('imutável: nem RH nem service_role alteram, apagam ou inserem diretamente', async () => {
    const [ev] = await eventsFor('PAYROLL_EXPORTED');
    const hrUpdate = await hr.client.from('security_audit_events').update({ metadata: {} }).eq('id', ev!.id).select('id');
    expect(hrUpdate.error?.code).toBe('42501');
    const hrDelete = await hr.client.from('security_audit_events').delete().eq('id', ev!.id);
    expect(hrDelete.error?.code).toBe('42501');
    const hrInsert = await hr.client.from('security_audit_events').insert({
      organization_id: orgId,
      event_type: 'PAYROLL_EXPORTED',
      target_table: 'companies',
    });
    expect(hrInsert.error?.code).toBe('42501');

    const svcUpdate = await admin.from('security_audit_events').update({ metadata: {} }).eq('id', ev!.id);
    expect(svcUpdate.error?.code).toBe('42501');
    const svcDelete = await admin.from('security_audit_events').delete().eq('id', ev!.id);
    expect(svcDelete.error?.code).toBe('42501');
  });

  it('list_security_audit_events: e-mail do ator, filtro, paginação keyset e bloqueio de terceiros', async () => {
    const first = await hr.client.rpc('list_security_audit_events', { p_organization_id: orgId, p_limit: 2 });
    expect(first.error).toBeNull();
    const page1 = first.data as { id: string; occurred_at: string; actor_email: string | null }[];
    expect(page1).toHaveLength(2);

    const next = await hr.client.rpc('list_security_audit_events', {
      p_organization_id: orgId,
      p_limit: 100,
      p_before_occurred_at: page1[1]!.occurred_at,
      p_before_id: page1[1]!.id,
    });
    const rest = next.data as { id: string }[];
    expect(rest.some((e) => page1.some((p) => p.id === e.id))).toBe(false);

    const filtered = await hr.client.rpc('list_security_audit_events', {
      p_organization_id: orgId,
      p_event_type: 'PAYROLL_EXPORTED',
    });
    const payroll = filtered.data as { event_type: string; actor_email: string | null }[];
    expect(payroll.map((e) => e.event_type)).toEqual(['PAYROLL_EXPORTED']);
    expect(payroll[0]!.actor_email).toBe(`hr-4b-${tag}@test.local`);

    const empList = await emp.client.rpc('list_security_audit_events', { p_organization_id: orgId });
    expect(empList.error?.code).toBe('42501');
    const outsiderList = await outsider.client.rpc('list_security_audit_events', { p_organization_id: orgId });
    expect(outsiderList.error?.code).toBe('42501');
  });

  it('x-request-id inválido não é gravado (sanitização no banco)', async () => {
    const bad = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { 'x-request-id': 'curto' } },
    });
    await bad.auth.signInWithPassword({ email: `hr-4b-${tag}@test.local`, password: 'TestPass123!' });
    const res = await bad.rpc('log_payroll_export', {
      p_organization_id: orgId,
      p_company_id: companyId,
      p_reference_month: '2026-09',
      p_branch_id: null as unknown as string,
      p_format: 'csv',
      p_row_count: 0,
      p_file_sha256: 'c'.repeat(64),
      p_byte_size: 10,
    });
    expect(res.error).toBeNull();
    const { data } = await admin.from('security_audit_events').select('request_id').eq('id', res.data as string).single();
    expect(data?.request_id).toBeNull();
  });
});
