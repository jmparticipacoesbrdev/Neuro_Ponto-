import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getPayrollReport } from '@/infrastructure/repositories/payroll-repository';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A05-01: a hora local histórica vem do fuso CAPTURADO no registro (rep_fiscal_records.zone),
// nunca do fuso atual da filial. Fixture própria: a filial muda de fuso no meio do teste.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

type Authed = { userId: string; client: SupabaseClient };

async function authed(email: string): Promise<Authed> {
  const password = 'TestPass123!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: signErr } = await client.auth.signInWithPassword({ email, password });
  if (signErr) throw new Error(signErr.message);
  return { userId: data.user.id, client };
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

async function single<T>(promise: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await promise;
  if (error || !data) throw new Error(error?.message ?? 'resultado vazio');
  return data as T;
}

describe('Fase 5B Integration — fuso histórico das marcações (A05-01)', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId = '';
  let companyId = '';
  let matrizId = '';
  let sulId = '';
  let employee: Authed;
  let colleague: Authed;
  let hr: Authed;
  let outsider: Authed;
  let employeeId = '';
  let colleaguePunchId = '';
  const idempotencyKey = randomUUID();
  let punchId = '';

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org 5B ${tag}`, slug: `org-5b-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa 5B ${tag} Ltda`, trade_name: 'Empresa 5B', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branches = await single<{ id: string; name: string }[]>(admin.from('branches').insert([
      { organization_id: orgId, company_id: companyId, name: 'Matriz 5B', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo' },
      { organization_id: orgId, company_id: companyId, name: 'Sul 5B', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo' },
    ]).select('id, name'));
    matrizId = branches.find((b) => b.name === 'Matriz 5B')!.id;
    sulId = branches.find((b) => b.name === 'Sul 5B')!.id;
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 5B', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00:00', exit_time: '17:00:00',
    }).select('id').single());

    [employee, colleague, hr, outsider] = await Promise.all([
      authed(`emp-5b-${tag}@test.local`),
      authed(`col-5b-${tag}@test.local`),
      authed(`hr-5b-${tag}@test.local`),
      authed(`out-5b-${tag}@test.local`),
    ]);
    const outsiderOrg = await single<{ id: string }>(admin.from('organizations').insert({ name: `Org 5B out ${tag}`, slug: `org-5b-out-${tag}` }).select('id').single());
    await single(admin.from('organization_members').insert([
      { organization_id: orgId, user_id: employee.userId, role: 'employee' },
      { organization_id: orgId, user_id: colleague.userId, role: 'employee' },
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: outsiderOrg.id, user_id: outsider.userId, role: 'hr' },
    ]).select('id'));
    const emps = await single<{ id: string; user_id: string }[]>(admin.from('employees').insert([
      { organization_id: orgId, company_id: companyId, branch_id: matrizId, work_schedule_id: schedule.id, user_id: employee.userId, full_name: 'Empregado 5B', cpf: cpfFrom(seed + 1), admission_date: '2025-01-02' },
      { organization_id: orgId, company_id: companyId, branch_id: matrizId, work_schedule_id: schedule.id, user_id: colleague.userId, full_name: 'Colega 5B', cpf: cpfFrom(seed + 2), admission_date: '2025-01-02' },
    ]).select('id, user_id'));
    employeeId = emps.find((e) => e.user_id === employee.userId)!.id;

    const first = await employee.client.rpc('register_punch', { p_idempotency_key: idempotencyKey, p_source: 'WEB' });
    if (first.error) throw new Error(first.error.message);
    punchId = first.data.id;
    expect(first.data.branch_timezone).toBe('America/Sao_Paulo');
    const other = await colleague.client.rpc('register_punch', { p_idempotency_key: randomUUID(), p_source: 'WEB' });
    if (other.error) throw new Error(other.error.message);
    colleaguePunchId = other.data.id;

    // Depois das batidas, a filial passa a outro fuso.
    await single(admin.from('branches').update({ timezone: 'America/Campo_Grande' }).eq('id', matrizId).select('id'));
  });

  it('repetição idempotente devolve o fuso capturado, não o fuso atual da filial', async () => {
    const replay = await employee.client.rpc('register_punch', { p_idempotency_key: idempotencyKey, p_source: 'WEB' });
    expect(replay.error).toBeNull();
    expect(replay.data.id).toBe(punchId);
    expect(replay.data.branch_timezone).toBe('America/Sao_Paulo');
    expect(replay.data.branch_name).toBe('Matriz 5B');
  });

  it('get_punch_time_zones: titular vê o próprio fuso capturado e não vê o do colega', async () => {
    const { data, error } = await employee.client.rpc('get_punch_time_zones', { p_punch_ids: [punchId, colleaguePunchId] });
    expect(error).toBeNull();
    expect(data).toEqual([{ punch_id: punchId, zone: 'America/Sao_Paulo', reconstructed: false }]);
  });

  it('get_punch_time_zones: RH da organização vê ambos; RH de outra organização e anon nada', async () => {
    const ok = await hr.client.rpc('get_punch_time_zones', { p_punch_ids: [punchId, colleaguePunchId] });
    expect(ok.error).toBeNull();
    expect((ok.data as { punch_id: string }[]).map((r) => r.punch_id).sort()).toEqual([punchId, colleaguePunchId].sort());

    const out = await outsider.client.rpc('get_punch_time_zones', { p_punch_ids: [punchId] });
    expect(out.error).toBeNull();
    expect(out.data).toEqual([]);

    const none = await anon.rpc('get_punch_time_zones', { p_punch_ids: [punchId] });
    expect(none.error).not.toBeNull();
  });

  it('get_punch_time_zones recusa lotes acima de 2000 ids', async () => {
    const ids = Array.from({ length: 2001 }, () => randomUUID());
    const { error } = await hr.client.rpc('get_punch_time_zones', { p_punch_ids: ids });
    expect(error?.message).toContain('TOO_MANY_PUNCH_IDS');
  });

  it('fechamento: grava a filial no snapshot e apura com o fuso capturado (sessão do RH)', async () => {
    serverClient = hr.client;
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
      .format(new Date()).slice(0, 7);
    const closure = await buildEmployeeMonthClosure(orgId, employeeId, month);
    expect(closure).not.toBeNull();
    expect(closure!.snapshotJson.branchId).toBe(matrizId);
    expect(closure!.snapshotJson.branchTimezone).toBe('America/Campo_Grande');
  });

  it('folha: o filtro de filial usa a filial gravada no espelho fechado, não a atual', async () => {
    const MONTH = '2026-09';
    await single(admin.from('monthly_timesheets').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, reference_month: MONTH,
      period_start: `${MONTH}-01`, period_end: `${MONTH}-30`, time_bank_policy_applied: 'BANK_6M',
      snapshot_json: { branchId: matrizId, branchName: 'Matriz 5B', bankEntries: [], days: [] },
      totals_json: {
        workedClockMinutes: 0, timeBankPolicy: 'BANK_6M',
        payrollOvertime50Minutes: 0, expiredPayoutMinutes: 0, payrollOvertime100Minutes: 0, nightClockMinutes: 0, nightExtensionMinutes: 0, nightReductionMinutes: 0, payrollDeficitMinutes: 0, closingBankBalanceMinutes: 0, expectedMinutes: 0, deficitMinutes: 0, overtime50Minutes: 0, overtime100Minutes: 0,
      },
      timesheet_hash: 'c'.repeat(64), closed_by_user_id: hr.userId,
    }).select('id'));
    // O colaborador é transferido para a filial Sul depois do fechamento.
    await single(admin.from('employees').update({ branch_id: sulId }).eq('id', employeeId).select('id'));

    serverClient = hr.client;
    const matriz = await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: MONTH, branchId: matrizId });
    expect(matriz!.lines.map((l) => l.employeeName)).toEqual(['Empregado 5B']);
    const sul = await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: MONTH, branchId: sulId });
    expect(sul!.lines).toEqual([]);
  });

  it('par com entrada e saída gravadas em fusos diferentes: o fechamento conta o tempo real', async () => {
    // O colaborador já está na filial Sul (São Paulo). Entrada gravada em São Paulo; a filial
    // passa a Campo Grande; saída gravada 120 min depois. Cada batida guarda o próprio fuso.
    const { data: counter } = await admin.from('company_nsr_counters').select('last_nsr').eq('company_id', companyId).single();
    const base = Number(counter!.last_nsr);
    const mark = (nsr: number, at: string) => ({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, branch_id: sulId, nsr,
      punched_at: at, idempotency_key: randomUUID(), source: 'WEB', geofence_mode_applied: 'NONE',
      geofence_status: 'NOT_REQUIRED', integrity_hash: 'f'.repeat(64),
    });
    const entry = await single<{ id: string }>(admin.from('time_punches').insert(mark(base + 1, '2026-06-01T11:00:00.000Z')).select('id').single());
    await single(admin.from('branches').update({ timezone: 'America/Campo_Grande' }).eq('id', sulId).select('id'));
    const exit = await single<{ id: string }>(admin.from('time_punches').insert(mark(base + 2, '2026-06-01T13:00:00.000Z')).select('id').single());
    await single(admin.from('company_nsr_counters').update({ last_nsr: base + 2 }).eq('company_id', companyId).select('company_id'));

    const zones = await hr.client.rpc('get_punch_time_zones', { p_punch_ids: [entry.id, exit.id] });
    expect(new Map((zones.data as { punch_id: string; zone: string }[]).map((z) => [z.punch_id, z.zone]))).toEqual(
      new Map([[entry.id, 'America/Sao_Paulo'], [exit.id, 'America/Campo_Grande']]),
    );

    serverClient = hr.client;
    const closure = await buildEmployeeMonthClosure(orgId, employeeId, '2026-06');
    const june1 = closure!.monthly.days.find((d) => d.shiftDate === '2026-06-01')!;
    expect(june1.pairs).toEqual([
      expect.objectContaining({ entryPunchId: entry.id, exitPunchId: exit.id, entryMinute: 480, exitMinute: 540, durationMinutes: 120 }),
    ]);
    expect(june1.workedClockMinutes).toBe(120);
  });
});
