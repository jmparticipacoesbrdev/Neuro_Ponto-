import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A05-01 (sobreaviso): fechamentos reais de maio e junho com troca de fuso da filial entre
// eles. Sobreaviso de 60 min entre 03h e 04h UTC de 01/06 (meia-noite de São Paulo = 03h UTC;
// de Campo Grande = 04h UTC). A soma das duas competências tem de ser 60 nos dois sentidos.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const SP = 'America/Sao_Paulo';
const CG = 'America/Campo_Grande';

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

type OnCallSnapshot = { fromUtc: string; untilUtc: string; totalScheduledMinutes: number };

describe('A05-01 Integration — sobreaviso entre competências com troca de fuso', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 500_000;
  let orgId = '';
  let companyId = '';
  let hr: Authed;
  let scheduleId = '';

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org OC ${tag}`, slug: `org-oc-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa OC ${tag} Ltda`, trade_name: 'Empresa OC', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    scheduleId = (await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 OC', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
    hr = await authed(`hr-oc-${tag}@test.local`);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: hr.userId, role: 'hr' }).select('id'));
  });

  async function scenario(name: string, mayZone: string, juneZone: string, cpfSeed: number) {
    const branchId = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name, geofence_mode: 'NONE', timezone: mayZone,
    }).select('id').single())).id;
    const employeeId = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branchId, work_schedule_id: scheduleId,
      full_name: name, cpf: cpfFrom(cpfSeed), admission_date: '2026-01-02',
    }).select('id').single())).id;
    const shift = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, created_by_user_id: hr.userId,
      starts_at: '2026-06-01T03:00:00Z', ends_at: '2026-06-01T04:00:00Z',
    });
    expect(shift.error).toBeNull();

    const close = async (month: string) => {
      serverClient = hr.client;
      const result = await buildEmployeeMonthClosure(orgId, employeeId, month);
      if (!result) throw new Error('sem colaborador');
      const args = verifiedClosureArgs({
        organizationId: orgId, companyId, employeeId, referenceMonth: month,
        snapshot: result.snapshotJson, totals: result.totalsJson,
      }, hr.userId, process.env.CLOSURE_HMAC_KEY ?? '');
      const { error } = await hr.client.rpc('close_monthly_timesheet', args);
      if (error) throw new Error(`close ${month}: ${error.message}`);
      return result.snapshotJson.onCall as OnCallSnapshot;
    };

    const may = await close('2026-05');
    await single(admin.from('branches').update({ timezone: juneZone }).eq('id', branchId).select('id'));
    const june = await close('2026-06');
    return { employeeId, may, june };
  }

  it('São Paulo → Campo Grande: a hora não desaparece', async () => {
    const { employeeId, may, june } = await scenario('Filial SP-CG', SP, CG, seed + 1);
    expect(may.untilUtc).toBe('2026-06-01T03:00:00.000Z');
    expect(june.fromUtc).toBe(may.untilUtc);
    expect([may.totalScheduledMinutes, june.totalScheduledMinutes]).toEqual([0, 60]);

    // A trava de período fechado usa os mesmos limites: o plantão de 03h–04h UTC pertence a
    // junho (fechado), embora seja antes da meia-noite de Campo Grande. Cancelá-lo é recusado.
    const late = await hr.client.from('on_call_shifts').update({ status: 'CANCELLED' })
      .eq('employee_id', employeeId).select('id');
    expect(late.error?.message).toContain('PERIOD_CLOSED');
  });

  it('Campo Grande → São Paulo: a hora não é contada duas vezes', async () => {
    const { may, june } = await scenario('Filial CG-SP', CG, SP, seed + 2);
    expect(may.untilUtc).toBe('2026-06-01T04:00:00.000Z');
    expect(june.fromUtc).toBe(may.untilUtc);
    expect([may.totalScheduledMinutes, june.totalScheduledMinutes]).toEqual([60, 0]);
  });
});
