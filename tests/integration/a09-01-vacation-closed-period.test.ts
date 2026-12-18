import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { getPayrollReport } from '@/infrastructure/repositories/payroll-repository';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';

let serverClient: SupabaseClient;
let sessionOrgId = '';
let sessionUserId = '';
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));
vi.mock('@/infrastructure/repositories/session-context', () => ({
  canAccessPanel: () => true,
  getSessionContext: async () => ({ userId: sessionUserId, activeOrg: { organizationId: sessionOrgId, role: 'hr' } }),
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A09-01: férias (e o abono pecuniário) que tocam competência fechada não podem ser criadas
// nem aprovadas; o fechamento exige decisão das pendentes; a folha lê o abono congelado.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const ACQ = { p_acquisition_start: '2025-01-02', p_acquisition_end: '2026-01-01', p_entitled_days: 30 };
const CLOSED_MESSAGE = 'Competência fechada: as férias deste período não podem ser alteradas.';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('A09-01 Integration — férias e abono em competência fechada', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId = '';
  let companyId = '';
  let branchId = '';
  let employeeId = '';
  let hrUserId = '';
  let hr: SupabaseClient;
  let db: pg.Client;

  async function requestVacation(start: string, end: string, abono = 0) {
    return hr.rpc('request_vacation', {
      ...ACQ, p_start_date: start, p_end_date: end, p_abono_pecuniario_days: abono,
      p_organization_id: orgId, p_employee_id: employeeId,
    });
  }

  async function review(id: string, decision: 'APPROVED' | 'REJECTED') {
    return hr.rpc('review_vacation_request', {
      p_vacation_id: id, p_decision: decision, p_review_note: decision === 'REJECTED' ? 'Recusado no teste' : undefined,
    });
  }

  async function closureArgs(month: string) {
    serverClient = hr;
    const result = await buildEmployeeMonthClosure(orgId, employeeId, month);
    if (!result) throw new Error('colaborador ausente');
    return verifiedClosureArgs({
      organizationId: orgId, companyId, employeeId, referenceMonth: month,
      snapshot: result.snapshotJson, totals: result.totalsJson,
    }, hrUserId, process.env.CLOSURE_HMAC_KEY ?? '');
  }

  async function closedSheet(month: string) {
    const { rows } = await db.query(
      'SELECT snapshot_json, timesheet_hash FROM public.monthly_timesheets WHERE employee_id = $1 AND reference_month = $2',
      [employeeId, month],
    );
    return rows[0] as { snapshot_json: Record<string, unknown>; timesheet_hash: string } | undefined;
  }

  // Simula dados legados (anteriores à trava): grava sem disparar gatilhos.
  async function legacyVacation(start: string, end: string, status: 'PENDING' | 'APPROVED', abono = 0): Promise<string> {
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL session_replication_role = replica');
      const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
      const { rows } = await db.query(
        `INSERT INTO public.vacation_requests (organization_id, company_id, employee_id, acquisition_start, acquisition_end,
           concession_limit, entitled_days, start_date, end_date, days_count, abono_pecuniario_days, status,
           requested_by_user_id, reviewed_by_user_id, reviewed_at)
         VALUES ($1, $2, $3, '2025-01-02', '2026-01-01', '2026-12-31', 30, $4, $5, $6, $7, $8, $9,
           CASE WHEN $8 = 'APPROVED' THEN $9::uuid END, CASE WHEN $8 = 'APPROVED' THEN now() END)
         RETURNING id`,
        [orgId, companyId, employeeId, start, end, days, abono, status, hrUserId],
      );
      await db.query('COMMIT');
      return rows[0].id;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
  }

  async function asHr<T>(fn: () => Promise<T>): Promise<T> {
    await db.query('SET LOCAL ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: hrUserId, role: 'authenticated' })]);
    return fn();
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A09 ${tag}`, slug: `org-a09-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A09 ${tag} Ltda`, trade_name: 'Empresa A09', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    branchId = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz A09', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 A09', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00:00', exit_time: '17:00:00',
    }).select('id').single());

    const email = `hr-a09-${tag}@test.local`;
    const password = 'TestPass123!';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(created.error?.message);
    hrUserId = created.data.user.id;
    hr = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const signed = await hr.auth.signInWithPassword({ email, password });
    if (signed.error) throw new Error(signed.error.message);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: hrUserId, role: 'hr' }).select('id'));
    employeeId = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branchId, work_schedule_id: schedule.id,
      full_name: 'Férias A09', cpf: cpfFrom(seed + 1), admission_date: '2025-01-02',
    }).select('id').single())).id;
    sessionOrgId = orgId;
    sessionUserId = hrUserId;
  });

  afterAll(async () => {
    await db?.end();
  });

  it('fechamento com férias pendentes é recusado; decididas, o mês fecha com as férias congeladas', async () => {
    const pending = await requestVacation('2026-08-10', '2026-08-23');
    expect(pending.error).toBeNull();
    const blocked = await hr.rpc('close_monthly_timesheet', await closureArgs('2026-08'));
    expect(blocked.error?.message).toContain('PENDING_VACATIONS_EXIST');

    expect((await review(pending.data.id, 'REJECTED')).error).toBeNull();
    const closed = await hr.rpc('close_monthly_timesheet', await closureArgs('2026-08'));
    expect(closed.error).toBeNull();
    expect((await closedSheet('2026-08'))!.snapshot_json.vacations).toEqual([]);
  });

  it('criar férias em competência fechada é recusado', async () => {
    const created = await requestVacation('2026-08-24', '2026-08-28');
    expect(created.error?.message).toContain('PERIOD_CLOSED');
  });

  it('pendência legada: aprovar após o fechamento é recusado, recusar continua permitido', async () => {
    const before = await closedSheet('2026-08');
    const legacy = await legacyVacation('2026-08-03', '2026-08-07', 'PENDING');
    const approve = await review(legacy, 'APPROVED');
    expect(approve.error?.message).toContain('PERIOD_CLOSED');
    expect((await db.query('SELECT status FROM public.vacation_requests WHERE id = $1', [legacy])).rows[0].status).toBe('PENDING');
    expect((await review(legacy, 'REJECTED')).error).toBeNull();
    expect(await closedSheet('2026-08')).toEqual(before);
  });

  it('as rotas respondem 409 com mensagem amigável', async () => {
    serverClient = hr;
    const { POST } = await import('@/app/api/vacations/route');
    const res = await POST(new Request('http://localhost/api/vacations', {
      method: 'POST',
      body: JSON.stringify({
        acquisitionStart: '2025-01-02', acquisitionEnd: '2026-01-01', startDate: '2026-08-24', endDate: '2026-08-28',
        entitledDays: 30, abonoPecuniarioDays: 0, organizationId: orgId, employeeId,
      }),
    }));
    expect(res.status).toBe(409);
    expect((await res.json()).message).toBe(CLOSED_MESSAGE);

    const legacy = await legacyVacation('2026-08-24', '2026-08-28', 'PENDING');
    const { POST: REVIEW } = await import('@/app/api/vacations/[id]/review/route');
    const reviewed = await REVIEW(
      new Request(`http://localhost/api/vacations/${legacy}/review`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVED' }) }),
      { params: Promise.resolve({ id: legacy }) },
    );
    expect(reviewed.status).toBe(409);
    expect((await reviewed.json()).message).toBe(CLOSED_MESSAGE);
    expect((await review(legacy, 'REJECTED')).error).toBeNull();
  });

  it('concorrência — aprovação antes do fechamento: o fechamento falha STALE e o refeito congela o abono', async () => {
    const created = await requestVacation('2026-09-14', '2026-09-27', 5);
    expect(created.error).toBeNull();
    const vacationId = created.data.id as string;
    const args = await closureArgs('2026-09');
    await db.query('BEGIN');
    let outcome: Promise<string>;
    try {
      await asHr(() => db.query("SELECT public.review_vacation_request($1, 'APPROVED', NULL)", [vacationId]));
      outcome = Promise.resolve(hr.rpc('close_monthly_timesheet', args)).then(({ error }) => error?.message ?? 'ok');
      await sleep(400);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    // O fechamento espera a aprovação; ao seguir, a revisão do colaborador já mudou.
    expect(await outcome).toContain('STALE_CLOSURE');

    const retry = await hr.rpc('close_monthly_timesheet', await closureArgs('2026-09'));
    expect(retry.error).toBeNull();
    const sheet = await closedSheet('2026-09');
    expect(sheet!.snapshot_json.vacations).toEqual([
      { id: vacationId, startDate: '2026-09-14', endDate: '2026-09-27', abonoPecuniarioDays: 5 },
    ]);
    const days = sheet!.snapshot_json.days as { status: string }[];
    expect(days.filter((d) => d.status === 'VACATION')).toHaveLength(14);
  });

  it('concorrência — fechamento antes do pedido: o pedido espera e é recusado', async () => {
    const args = await closureArgs('2026-10');
    await db.query('BEGIN');
    let outcome: Promise<string>;
    try {
      await asHr(() => db.query(
        'SELECT public.close_monthly_timesheet($1, $2, $3, $4, $5, $6)',
        [args.p_employee_id, args.p_reference_month, args.p_snapshot, args.p_totals, args.p_timesheet_hash, args.p_proof],
      ));
      outcome = Promise.resolve(requestVacation('2026-10-05', '2026-10-09')).then(({ error }) => error?.message ?? 'ok');
      await sleep(400);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    expect(await outcome).toContain('PERIOD_CLOSED');
    expect((await closedSheet('2026-10'))!.snapshot_json.vacations).toEqual([]);
  });

  it('folha: o abono vem do espelho; aprovação legada posterior não altera reemissões', async () => {
    serverClient = hr;
    const filter = { organizationId: orgId, companyId, branchId };
    const first = await getPayrollReport({ ...filter, referenceMonth: '2026-10' });
    // Aprovação feita fora da trava (legado) com abono dentro de outubro, já fechado.
    await legacyVacation('2026-10-19', '2026-10-23', 'APPROVED', 10);
    const second = await getPayrollReport({ ...filter, referenceMonth: '2026-10' });
    expect(first!.lines[0]!.verbas.ABONO_PEC_DIAS).toBe(0);
    expect(second!.lines).toEqual(first!.lines);

    const september = await getPayrollReport({ ...filter, referenceMonth: '2026-09' });
    expect(september!.lines[0]!.verbas.ABONO_PEC_DIAS).toBe(5);
    expect(september!.lines[0]!.verbas.FERIAS_DIAS).toBe(14);
  });

  it('as guardas não são executáveis diretamente por anon/authenticated/service_role', async () => {
    for (const fn of ['public.guard_vacation_closed_period()', 'public.guard_closure_pending_vacations()']) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const { rows } = await db.query("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, fn]);
        expect(rows[0].ok, `${role} ${fn}`).toBe(false);
      }
    }
  });
});
