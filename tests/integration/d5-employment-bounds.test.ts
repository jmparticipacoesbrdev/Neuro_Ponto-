import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';
import { getPayrollReport } from '@/infrastructure/repositories/payroll-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));
let sessionUser = { userId: '', organizationId: '' };
vi.mock('@/infrastructure/repositories/session-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/infrastructure/repositories/session-context')>()),
  getSessionContext: async () => ({
    userId: sessionUser.userId,
    email: 'hr@test.local',
    memberships: [],
    activeOrg: { organizationId: sessionUser.organizationId, role: 'hr' },
  }),
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// D5: no mês da admissão, os dias anteriores não são jornada esperada nem falta; batida fora
// do contrato bloqueia o fechamento (rota e banco) até ser desconsiderada por ajuste.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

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

describe('D5 Integration — mês parcial e batida fora do contrato', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 600_000;
  let orgId = '';
  let companyId = '';
  let employeeId = '';
  let hr: Authed;
  let manager: Authed;
  const outsidePunches: string[] = [];

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org D5 ${tag}`, slug: `org-d5-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa D5 ${tag} Ltda`, trade_name: 'Empresa D5', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branchId = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz D5', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    const scheduleId = (await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 D5', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
    [hr, manager] = await Promise.all([authed(`hr-d5-${tag}@test.local`), authed(`mgr-d5-${tag}@test.local`)]);
    sessionUser = { userId: hr.userId, organizationId: orgId };
    await single(admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: orgId, user_id: manager.userId, role: 'manager' },
    ]).select('id'));
    // Admitido em 15/06/2026 (segunda): 12 dias úteis em junho.
    employeeId = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branchId, work_schedule_id: scheduleId,
      full_name: 'Admitido D5', cpf: cpfFrom(seed + 1), admission_date: '2026-06-15',
    }).select('id').single())).id;

    // Batidas em 10/06, antes da admissão (por exemplo, treinamento registrado por engano).
    const { data: counter } = await admin.from('company_nsr_counters').select('last_nsr').eq('company_id', companyId).single();
    let nsr = Number(counter!.last_nsr);
    for (const at of ['2026-06-10T11:00:00Z', '2026-06-10T20:00:00Z']) {
      nsr += 1;
      const row = await single<{ id: string }>(admin.from('time_punches').insert({
        organization_id: orgId, company_id: companyId, employee_id: employeeId, branch_id: branchId, nsr,
        punched_at: at, idempotency_key: randomUUID(), source: 'WEB', geofence_mode_applied: 'NONE',
        geofence_status: 'NOT_REQUIRED', integrity_hash: 'd'.repeat(64),
      }).select('id').single());
      outsidePunches.push(row.id);
    }
    await single(admin.from('company_nsr_counters').update({ last_nsr: nsr }).eq('company_id', companyId).select('company_id'));
  });

  async function prepare() {
    serverClient = hr.client;
    const result = await buildEmployeeMonthClosure(orgId, employeeId, '2026-06');
    if (!result) throw new Error('sem colaborador');
    return {
      result,
      args: verifiedClosureArgs({
        organizationId: orgId, companyId, employeeId, referenceMonth: '2026-06',
        snapshot: result.snapshotJson, totals: result.totalsJson,
      }, hr.userId, process.env.CLOSURE_HMAC_KEY ?? ''),
    };
  }

  const closeViaRoute = async () => {
    const { POST } = await import('@/app/api/timesheets/close/route');
    serverClient = hr.client;
    return POST(new Request('http://localhost/api/timesheets/close', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ employeeId, referenceMonth: '2026-06' }),
    }));
  };

  it('batida fora do contrato bloqueia o fechamento na rota e no banco', async () => {
    const { result, args } = await prepare();
    const june10 = result.monthly.days.find((d) => d.shiftDate === '2026-06-10')!;
    expect(june10.status).toBe('NOT_EMPLOYED');
    expect(june10.flags).toContain('PUNCH_OUTSIDE_EMPLOYMENT');

    const res = await closeViaRoute();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('PUNCH_OUTSIDE_EMPLOYMENT');

    const direct = await hr.client.rpc('close_monthly_timesheet', args);
    expect(direct.error?.message).toContain('PUNCH_OUTSIDE_EMPLOYMENT');
  });

  it('desconsideradas as batidas, fecha só com os dias do contrato e concilia com a folha', async () => {
    for (const target of outsidePunches) {
      const req = await hr.client.rpc('request_punch_adjustment', {
        p_adjustment_type: 'DISREGARD_PUNCH', p_employee_id: employeeId, p_shift_date: '2026-06-10',
        p_target_punch_id: target, p_reason: 'Batida anterior à admissão',
      });
      expect(req.error).toBeNull();
      const review = await manager.client.rpc('review_punch_adjustment', { p_adjustment_id: req.data.id, p_decision: 'APPROVED' });
      expect(review.error).toBeNull();
    }

    const res = await closeViaRoute();
    expect(res.status).toBe(201);

    const sheet = await single<{ totals_json: { expectedMinutes: number; deficitMinutes: number }; snapshot_json: { employmentStart: string; days: { shiftDate: string; status: string }[] } }>(
      hr.client.from('monthly_timesheets').select('totals_json, snapshot_json').eq('employee_id', employeeId).eq('reference_month', '2026-06').single(),
    );
    expect(sheet.totals_json.expectedMinutes).toBe(12 * 480);
    expect(sheet.totals_json.deficitMinutes).toBe(12 * 480);
    expect(sheet.snapshot_json.employmentStart).toBe('2026-06-15');
    expect(sheet.snapshot_json.days.filter((d) => d.status === 'ABSENT').map((d) => d.shiftDate)[0]).toBe('2026-06-15');
    expect(sheet.snapshot_json.days.filter((d) => d.shiftDate < '2026-06-15').every((d) => d.status === 'NOT_EMPLOYED')).toBe(true);

    // Banco de horas: o débito do mês é só o dos 12 dias do contrato.
    const ledger = await hr.client.from('time_bank_entries').select('minutes').eq('employee_id', employeeId).eq('reference_month', '2026-06');
    expect((ledger.data ?? []).reduce((acc, row) => acc + row.minutes, 0)).toBe(-12 * 480);

    serverClient = hr.client;
    const payroll = await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: '2026-06', branchId: null });
    const line = payroll!.lines.find((l) => l.employeeId === employeeId)!;
    expect(line.metrics.expectedMinutes).toBe(12 * 480);
    expect(line.metrics.deficitMinutes).toBe(12 * 480);
  });
});
