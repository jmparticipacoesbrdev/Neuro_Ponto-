import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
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

// A06-01: sobreaviso que toca uma competência fechada não pode ser criado, cancelado ou
// alterado; o espelho fechado e a base precisam continuar conciliados em qualquer ordem.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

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

describe('Fase 5C Integration — sobreaviso em competência fechada (A06-01)', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId = '';
  let companyId = '';
  let employeeId = '';
  let hrUserId = '';
  let hr: SupabaseClient;
  let db: pg.Client;

  async function shift(startsAt: string, endsAt: string): Promise<string> {
    return (await single<{ id: string }>(hr.from('on_call_shifts').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId,
      created_by_user_id: hrUserId, starts_at: startsAt, ends_at: endsAt,
    }).select('id').single())).id;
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

  async function closedOnCall(month: string): Promise<string[]> {
    const { rows } = await db.query(
      "SELECT snapshot_json->'onCall'->'shifts' AS shifts FROM public.monthly_timesheets WHERE employee_id = $1 AND reference_month = $2",
      [employeeId, month],
    );
    return (rows[0].shifts as { id: string }[]).map((s) => s.id).sort();
  }

  async function status(id: string): Promise<string> {
    return (await db.query('SELECT status FROM public.on_call_shifts WHERE id = $1', [id])).rows[0].status;
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org 5C ${tag}`, slug: `org-5c-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa 5C ${tag} Ltda`, trade_name: 'Empresa 5C', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branch = await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz 5C', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single());
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 5C', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00:00', exit_time: '17:00:00',
    }).select('id').single());

    const email = `hr-5c-${tag}@test.local`;
    const password = 'TestPass123!';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(created.error?.message);
    hrUserId = created.data.user.id;
    hr = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const signed = await hr.auth.signInWithPassword({ email, password });
    if (signed.error) throw new Error(signed.error.message);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: hrUserId, role: 'hr' }).select('id'));
    employeeId = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branch.id, work_schedule_id: schedule.id,
      full_name: 'Plantonista 5C', cpf: cpfFrom(seed + 1), admission_date: '2025-01-02',
    }).select('id').single())).id;
    sessionOrgId = orgId;
    sessionUserId = hrUserId;
  });

  afterAll(async () => {
    await db?.end();
  });

  let augustShift = '';

  it('competência fechada: cancelar ou criar sobreaviso nela é recusado e o espelho continua conciliado', async () => {
    augustShift = await shift('2026-08-10T18:00:00-03:00', '2026-08-10T22:00:00-03:00');
    const close = await hr.rpc('close_monthly_timesheet', await closureArgs('2026-08'));
    expect(close.error).toBeNull();
    expect(await closedOnCall('2026-08')).toEqual([augustShift]);

    const cancel = await hr.from('on_call_shifts').update({ status: 'CANCELLED' }).eq('id', augustShift).select('id');
    expect(cancel.error?.message).toContain('PERIOD_CLOSED');
    expect(await status(augustShift)).toBe('SCHEDULED');

    const insert = await hr.from('on_call_shifts').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, created_by_user_id: hrUserId,
      starts_at: '2026-08-12T18:00:00-03:00', ends_at: '2026-08-12T22:00:00-03:00',
    });
    expect(insert.error?.message).toContain('PERIOD_CLOSED');
    expect(await closedOnCall('2026-08')).toEqual([augustShift]);
  });

  it('plantão que atravessa a virada para o mês fechado é recusado; mês aberto segue liberado', async () => {
    const crossing = await hr.from('on_call_shifts').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, created_by_user_id: hrUserId,
      starts_at: '2026-08-31T22:00:00-03:00', ends_at: '2026-09-01T02:00:00-03:00',
    });
    expect(crossing.error?.message).toContain('PERIOD_CLOSED');
    // Começa à meia-noite local de setembro: fora do período fechado.
    const open = await shift('2026-09-01T00:00:00-03:00', '2026-09-01T02:00:00-03:00');
    expect(await status(open)).toBe('SCHEDULED');
  });

  it('a rota responde 409 com mensagem amigável, sem repassar o erro do banco', async () => {
    serverClient = hr;
    const { PATCH, POST } = await import('@/app/api/on-call/route');
    const patch = await PATCH(new Request('http://localhost/api/on-call', {
      method: 'PATCH', body: JSON.stringify({ id: augustShift }),
    }));
    expect(patch.status).toBe(409);
    const patchBody = await patch.json();
    expect(patchBody.message).toBe('Competência fechada: o sobreaviso não pode ser alterado.');

    const post = await POST(new Request('http://localhost/api/on-call', {
      method: 'POST',
      body: JSON.stringify({
        companyId, employeeId, startsAt: '2026-08-14T21:00:00.000Z', endsAt: '2026-08-15T01:00:00.000Z',
      }),
    }));
    expect(post.status).toBe(409);
    expect((await post.json()).message).toBe('Competência fechada: o sobreaviso não pode ser alterado.');
  });

  it('concorrência — cancelamento antes do fechamento: o fechamento falha como STALE e o refeito omite o plantão', async () => {
    const september = await shift('2026-09-15T18:00:00-03:00', '2026-09-15T22:00:00-03:00');
    const args = await closureArgs('2026-09');
    await db.query('BEGIN');
    let outcome: Promise<string>;
    try {
      await db.query("UPDATE public.on_call_shifts SET status = 'CANCELLED' WHERE id = $1", [september]);
      outcome = Promise.resolve(hr.rpc('close_monthly_timesheet', args)).then(({ error }) => error?.message ?? 'ok');
      await sleep(400);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    expect(await outcome).toContain('STALE_CLOSURE');
    expect(await status(september)).toBe('CANCELLED');

    const retry = await hr.rpc('close_monthly_timesheet', await closureArgs('2026-09'));
    expect(retry.error).toBeNull();
    expect(await closedOnCall('2026-09')).not.toContain(september);
  });

  it('concorrência — fechamento antes do cancelamento: o cancelamento espera e é recusado', async () => {
    const october = await shift('2026-10-14T18:00:00-03:00', '2026-10-14T22:00:00-03:00');
    const args = await closureArgs('2026-10');
    await db.query('BEGIN');
    let outcome: Promise<string>;
    try {
      // Fechamento real com a sessão do RH, mantido aberto na transação.
      await db.query('SET LOCAL ROLE authenticated');
      await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: hrUserId, role: 'authenticated' })]);
      await db.query(
        'SELECT public.close_monthly_timesheet($1, $2, $3, $4, $5, $6)',
        [args.p_employee_id, args.p_reference_month, args.p_snapshot, args.p_totals, args.p_timesheet_hash, args.p_proof],
      );
      outcome = Promise.resolve(hr.from('on_call_shifts').update({ status: 'CANCELLED' }).eq('id', october).select('id'))
        .then(({ error }) => error?.message ?? 'ok');
      await sleep(400);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    expect(await outcome).toContain('PERIOD_CLOSED');
    expect(await status(october)).toBe('SCHEDULED');
    expect(await closedOnCall('2026-10')).toContain(october);
  });

  it('a guarda não é executável diretamente por anon/authenticated/service_role', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const { rows } = await db.query(
        "SELECT has_function_privilege($1, 'public.guard_on_call_closed_period()', 'EXECUTE') AS ok", [role],
      );
      expect(rows[0].ok, role).toBe(false);
    }
  });
});
