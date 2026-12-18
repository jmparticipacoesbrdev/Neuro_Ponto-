import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signTotemCredsProof, signTotemDeviceProof, signTotemFailureProof, signTotemIdProof } from '@/domain/totem/totp';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A03-02: autorização interna das RPCs SECURITY DEFINER expostas pela API. O totem público
// (anon) depende da prova HMAC do servidor; um autenticado sem vínculo não alcança objetos
// de outra organização. Toda recusa é conferida sem efeito no banco.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const HMAC_KEY = process.env.CLOSURE_HMAC_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

type Authed = { userId: string; client: SupabaseClient };
type Call = { name: string; fn: string; args: () => Record<string, unknown> };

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

async function single<T>(promise: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await promise;
  if (error || !data) throw new Error(error?.message ?? 'resultado vazio');
  return data as T;
}

const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');

describe('A03-02 Integration — autorização interna das RPCs expostas', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 2_200_000;
  const ids: Record<string, string> = {};
  const cpf = { emp: cpfFrom(seed + 1), other: cpfFrom(seed + 2) };
  const deviceKeyHash = hex(64);
  let hr: Authed;
  let emp: Authed;
  let outsider: Authed;
  let db: pg.Client;
  const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

  async function signIn(email: string): Promise<Authed> {
    const password = 'TestPass123!';
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
    const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const { error: signErr } = await client.auth.signInWithPassword({ email, password });
    if (signErr) throw new Error(signErr.message);
    return { userId: data.user.id, client };
  }

  // Fotografia de tudo que as chamadas recusadas poderiam alterar na organização.
  async function snapshot() {
    const { rows } = await db.query(`
      SELECT json_build_object(
        'punches', (SELECT count(*) FROM public.time_punches WHERE organization_id = $1),
        'rejected', (SELECT count(*) FROM public.punch_rejected_attempts WHERE organization_id = $1),
        'devices', (SELECT json_agg(json_build_object('a', active, 's', last_seen_at) ORDER BY id) FROM public.totem_devices WHERE organization_id = $1),
        'pins', (SELECT count(*) FROM public.employee_totem_pins WHERE employee_id = $2),
        'templates', (SELECT count(*) FROM public.employee_biometric_templates WHERE employee_id = $2),
        'consents', (SELECT json_agg(status ORDER BY id) FROM public.biometric_consents WHERE employee_id = $2),
        'lockouts', (SELECT count(*) FROM public.kiosk_credential_lockouts WHERE organization_id = $1),
        'unlocks', (SELECT count(*) FROM public.kiosk_unlock_events WHERE organization_id = $1),
        'totp', (SELECT count(*) FROM public.totem_totp_redemptions WHERE employee_id = $2),
        'exports', (SELECT count(*) FROM public.fiscal_export_logs WHERE organization_id = $1),
        'audit', (SELECT count(*) FROM public.security_audit_events WHERE organization_id = $1),
        'notices', (SELECT json_agg(json_build_object('a', active, 'x', archived_at) ORDER BY id) FROM public.notices WHERE organization_id = $1),
        'adjustments', (SELECT json_agg(status ORDER BY id) FROM public.punch_adjustments WHERE organization_id = $1),
        'vacations', (SELECT json_agg(status ORDER BY id) FROM public.vacation_requests WHERE organization_id = $1),
        'rate', (SELECT count(*) FROM np_rate.hits)
      ) AS s`, [ids.org, ids.emp]);
    return rows[0].s as Record<string, unknown>;
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    ids.org = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A0302 ${tag}`, slug: `org-a0302-${tag}` }).select('id').single())).id;
    ids.company = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: ids.org, legal_name: `Empresa A0302 ${tag} Ltda`, trade_name: 'Empresa A0302', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    ids.branch = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: ids.org, company_id: ids.company, name: 'Matriz A0302', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    const scheduleId = (await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: ids.org, name: '5x2 A0302', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
    [hr, emp, outsider] = await Promise.all([
      signIn(`hr-a0302-${tag}@test.local`), signIn(`emp-a0302-${tag}@test.local`), signIn(`out-a0302-${tag}@test.local`),
    ]);
    await single(admin.from('organization_members').insert([
      { organization_id: ids.org, user_id: hr.userId, role: 'hr' },
      { organization_id: ids.org, user_id: emp.userId, role: 'employee' },
    ]).select('id'));
    ids.emp = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: ids.org, company_id: ids.company, branch_id: ids.branch, work_schedule_id: scheduleId,
      full_name: 'Colaborador A0302', cpf: cpf.emp, admission_date: '2025-01-02', user_id: emp.userId,
    }).select('id').single())).id;

    const device = await hr.client.rpc('create_totem_device', {
      p_branch_id: ids.branch, p_name: 'Totem A0302', p_device_key_hash: deviceKeyHash, p_totp_secret_encrypted: 'cifra-de-teste', p_totp_step_seconds: 30,
    });
    expect(device.error).toBeNull();
    ids.device = device.data.id;
    const punch = await emp.client.rpc('register_punch', { p_idempotency_key: randomUUID(), p_source: 'WEB' });
    expect(punch.error).toBeNull();
    ids.punch = punch.data.id;
    const notice = await hr.client.rpc('create_notice', { p_organization_id: ids.org, p_title: `Aviso A0302 ${tag}`, p_body: 'Teste' });
    expect(notice.error).toBeNull();
    ids.notice = notice.data.id;
    const adj = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'INCLUDE_PUNCH', p_shift_date: '2026-03-11', p_reason: 'Ajuste para teste de RPC',
      p_requested_punched_at: '2026-03-11T11:00:00Z', p_requested_punch_type: 'IN',
    });
    expect(adj.error).toBeNull();
    ids.adjustment = adj.data.id;
    const vac = await emp.client.rpc('request_vacation', {
      p_acquisition_start: '2025-01-02', p_acquisition_end: '2026-01-01', p_entitled_days: 30,
      p_start_date: '2026-08-10', p_end_date: '2026-08-23', p_abono_pecuniario_days: 0,
    });
    expect(vac.error).toBeNull();
    ids.vacation = vac.data.id;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
  });

  // ---------------------------------------------------------------------------------------
  // Totem público (anon): sem prova, prova inválida e prova válida de outro alvo.
  // ---------------------------------------------------------------------------------------
  const ANON_CALLS: Call[] = [
    { name: 'resolve_totem_device_for_server sem prova', fn: 'resolve_totem_device_for_server', args: () => ({ p_device_key_hash: deviceKeyHash, p_proof: '' }) },
    { name: 'resolve_totem_device_for_server com prova inválida', fn: 'resolve_totem_device_for_server', args: () => ({ p_device_key_hash: deviceKeyHash, p_proof: hex(64) }) },
    { name: 'resolve_totem_device_for_server com prova de outra chave', fn: 'resolve_totem_device_for_server', args: () => ({ p_device_key_hash: deviceKeyHash, p_proof: signTotemDeviceProof(hex(64), HMAC_KEY) }) },
    { name: 'resolve_kiosk_employee_credentials com prova inválida', fn: 'resolve_kiosk_employee_credentials', args: () => ({ p_device_id: ids.device, p_cpf: cpf.emp, p_proof: hex(64) }) },
    { name: 'resolve_kiosk_employee_credentials com prova de outro CPF', fn: 'resolve_kiosk_employee_credentials', args: () => ({ p_device_id: ids.device, p_cpf: cpf.emp, p_proof: signTotemCredsProof(ids.device!, cpf.other, HMAC_KEY) }) },
    { name: 'register_kiosk_credential_failure com prova inválida', fn: 'register_kiosk_credential_failure', args: () => ({ p_device_id: ids.device, p_cpf: cpf.emp, p_proof: hex(64) }) },
    { name: 'register_kiosk_credential_failure com prova de outro dispositivo', fn: 'register_kiosk_credential_failure', args: () => ({ p_device_id: ids.device, p_cpf: cpf.emp, p_proof: signTotemFailureProof(randomUUID(), cpf.emp, HMAC_KEY) }) },
    {
      name: 'register_totem_punch com prova inválida', fn: 'register_totem_punch',
      args: () => ({ p_totem_device_id: ids.device, p_employee_id: ids.emp, p_idempotency_key: randomUUID(), p_verification_method: 'PIN', p_proof: hex(64) }),
    },
    {
      name: 'register_totem_punch com prova de identificação do dispositivo', fn: 'register_totem_punch',
      args: () => ({ p_totem_device_id: ids.device, p_employee_id: ids.emp, p_idempotency_key: randomUUID(), p_verification_method: 'PIN', p_proof: signTotemIdProof(ids.device!, HMAC_KEY) }),
    },
    { name: 'consume_rate_limit com prova inválida', fn: 'consume_rate_limit', args: () => ({ p_bucket: 'invitation_claim:ip', p_subject: '203.0.113.9', p_proof: hex(64) }) },
  ];

  it.each(ANON_CALLS.map((c) => [c.name, c] as const))('anon: %s é recusada sem dados nem efeitos', async (_n, call) => {
    const before = await snapshot();
    const { data, error } = await anon.rpc(call.fn, call.args());
    expect(error, `${call.fn} deveria recusar`).not.toBeNull();
    expect(data).toBeNull();
    expect(await snapshot()).toEqual(before);
  });

  it('controle: com a prova correta o totem é resolvido (as recusas acima vêm da prova)', async () => {
    const { data, error } = await anon.rpc('resolve_totem_device_for_server', {
      p_device_key_hash: deviceKeyHash, p_proof: signTotemDeviceProof(deviceKeyHash, HMAC_KEY),
    });
    expect(error).toBeNull();
    expect(JSON.stringify(data)).toContain(ids.device!);
    const creds = await anon.rpc('resolve_kiosk_employee_credentials', {
      p_device_id: ids.device, p_cpf: cpf.emp, p_proof: signTotemCredsProof(ids.device!, cpf.emp, HMAC_KEY),
    });
    expect(creds.error).toBeNull();
  });

  // ---------------------------------------------------------------------------------------
  // Autenticado sem vínculo, mirando objetos reais da organização.
  // ---------------------------------------------------------------------------------------
  const OUTSIDER_CALLS: Call[] = [
    { name: 'archive_notice', fn: 'archive_notice', args: () => ({ p_notice_id: ids.notice }) },
    { name: 'cancel_punch_adjustment', fn: 'cancel_punch_adjustment', args: () => ({ p_adjustment_id: ids.adjustment }) },
    { name: 'cancel_vacation_request', fn: 'cancel_vacation_request', args: () => ({ p_vacation_id: ids.vacation }) },
    { name: 'review_vacation_request', fn: 'review_vacation_request', args: () => ({ p_vacation_id: ids.vacation, p_decision: 'APPROVED' }) },
    { name: 'create_totem_device', fn: 'create_totem_device', args: () => ({ p_branch_id: ids.branch, p_name: 'Intruso', p_device_key_hash: hex(64), p_totp_secret_encrypted: 'x', p_totp_step_seconds: 30 }) },
    { name: 'revoke_totem_device', fn: 'revoke_totem_device', args: () => ({ p_device_id: ids.device }) },
    { name: 'set_employee_totem_pin', fn: 'set_employee_totem_pin', args: () => ({ p_pin_hash: hex(64), p_organization_id: ids.org, p_employee_id: ids.emp }) },
    {
      name: 'enroll_biometric_template', fn: 'enroll_biometric_template',
      args: () => ({ p_employee_id: ids.emp, p_embedding_ciphertext: 'x', p_embedding_iv: 'x', p_embedding_auth_tag: 'x', p_embedding_dim: 128, p_model_version: 'v1' }),
    },
    { name: 'grant_biometric_consent', fn: 'grant_biometric_consent', args: () => ({ p_term_version: 'v1', p_term_text_hash: hex(64), p_organization_id: ids.org, p_employee_id: ids.emp }) },
    { name: 'revoke_biometric_consent', fn: 'revoke_biometric_consent', args: () => ({ p_reason: 'Tentativa indevida', p_organization_id: ids.org, p_employee_id: ids.emp }) },
    { name: 'list_kiosk_lockouts', fn: 'list_kiosk_lockouts', args: () => ({ p_organization_id: ids.org }) },
    { name: 'release_kiosk_lockout', fn: 'release_kiosk_lockout', args: () => ({ p_organization_id: ids.org, p_scope: 'DEVICE', p_subject_id: ids.device, p_reason: 'Tentativa indevida' }) },
    { name: 'list_security_audit_events', fn: 'list_security_audit_events', args: () => ({ p_organization_id: ids.org, p_limit: 5 }) },
    {
      name: 'log_payroll_export', fn: 'log_payroll_export',
      args: () => ({ p_organization_id: ids.org, p_company_id: ids.company, p_reference_month: '2026-02', p_format: 'csv', p_row_count: 1, p_file_sha256: hex(64), p_byte_size: 10 }),
    },
    { name: 'log_rejected_punch_attempt', fn: 'log_rejected_punch_attempt', args: () => ({ p_source: 'WEB', p_organization_id: ids.org, p_employee_id: ids.emp }) },
    { name: 'audit_fiscal_export', fn: 'audit_fiscal_export', args: () => ({ p_manifest: '{}', p_proof: hex(64) }) },
    { name: 'resolve_totem_by_id_for_server', fn: 'resolve_totem_by_id_for_server', args: () => ({ p_device_id: ids.device, p_proof: hex(64) }) },
    {
      name: 'claim_totem_totp', fn: 'claim_totem_totp',
      args: () => ({ p_totem_device_id: ids.device, p_employee_id: ids.emp, p_totp_counter: 1, p_idempotency_key: randomUUID(), p_proof: hex(64) }),
    },
    { name: 'sign_monthly_timesheet', fn: 'sign_monthly_timesheet', args: () => ({ p_timesheet_id: randomUUID(), p_cpf_confirmation: cpf.emp }) },
    { name: 'register_punch para colaborador alheio', fn: 'register_punch', args: () => ({ p_idempotency_key: randomUUID(), p_source: 'WEB', p_organization_id: ids.org, p_employee_id: ids.emp }) },
  ];

  it.each(OUTSIDER_CALLS.map((c) => [c.name, c] as const))('sem vínculo: %s é recusada sem efeitos', async (_n, call) => {
    const before = await snapshot();
    const { data, error } = await outsider.client.rpc(call.fn, call.args());
    const empty = data === null || (Array.isArray(data) && data.length === 0);
    expect(error !== null || empty, `${call.fn} devolveu ${JSON.stringify(data)}`).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it('sem vínculo: leituras auxiliares não revelam nada da organização', async () => {
    const before = await snapshot();
    const checks = await Promise.all([
      outsider.client.rpc('has_org_role', { p_org_id: ids.org, p_roles: ['owner', 'admin', 'hr', 'manager', 'employee'] }),
      outsider.client.rpc('is_org_member', { p_org_id: ids.org }),
      outsider.client.rpc('get_punch_time_zones', { p_punch_ids: [ids.punch] }),
      outsider.client.rpc('closure_revision', { p_employee_id: ids.emp }),
      outsider.client.rpc('fiscal_revision', { p_company_id: ids.company }),
    ]);
    const [role, member, zones, closure, fiscal] = checks.map((c) => (c.error ? null : c.data));
    expect(role).toBe(false);
    expect(member).toBe(false);
    expect(zones === null || (Array.isArray(zones) && zones.length === 0) || (typeof zones === 'object' && Object.keys(zones ?? {}).length === 0)).toBe(true);
    expect(closure).toBeNull();
    expect(fiscal).toBeNull();
    expect(await snapshot()).toEqual(before);
  });
});
