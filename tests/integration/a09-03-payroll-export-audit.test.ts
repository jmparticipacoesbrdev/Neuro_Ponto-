import { createHash, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let serverClient: SupabaseClient;
let failAudit = false;
let failZip = false;
let sessionOrgId = '';
let sessionUserId = '';

vi.mock('@/infrastructure/supabase/server', () => ({
  // Mesma sessão real do RH; a falha de auditoria é simulada só na RPC log_payroll_export.
  createSupabaseServerClient: async () =>
    new Proxy(serverClient, {
      get(target, prop, receiver) {
        if (prop === 'rpc') {
          return (fn: string, args: unknown) =>
            failAudit && fn === 'log_payroll_export'
              ? Promise.resolve({ data: null, error: { message: 'AUDIT_DOWN', code: 'XX000' } })
              : target.rpc(fn, args as never);
        }
        return Reflect.get(target, prop, receiver);
      },
    }),
}));
vi.mock('@/infrastructure/repositories/session-context', () => ({
  canManageDirectory: () => true,
  getSessionContext: async () => ({ userId: sessionUserId, activeOrg: { organizationId: sessionOrgId, role: 'hr' } }),
}));
vi.mock('@/infrastructure/payroll/xlsx-zip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/infrastructure/payroll/xlsx-zip')>();
  return {
    zipXlsxParts: (...args: Parameters<typeof actual.zipXlsxParts>) => {
      if (failZip) throw new Error('ZIP_FAIL_A09');
      return actual.zipXlsxParts(...args);
    },
  };
});

dotenv.config({ path: '.env.local' });
dotenv.config();

// A09-03: PAYROLL_EXPORTED só existe para arquivo efetivamente gerado, com hash e tamanho
// dos bytes entregues. Falha de geração não produz evento; falha de auditoria não entrega.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const MONTH = '2026-09';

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

const TOTALS = Object.fromEntries([
  'workedClockMinutes', 'payrollOvertime50Minutes', 'expiredPayoutMinutes', 'payrollOvertime100Minutes',
  'nightClockMinutes', 'nightExtensionMinutes', 'nightReductionMinutes', 'payrollDeficitMinutes',
  'closingBankBalanceMinutes', 'expectedMinutes', 'deficitMinutes', 'overtime50Minutes', 'overtime100Minutes',
].map((k) => [k, 0]));

describe('A09-03 Integration — auditoria da exportação de folha só após a geração', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId = '';
  let companyId = '';
  let db: pg.Client;

  async function exportFile(format: 'csv' | 'xlsx') {
    const { GET } = await import('@/app/api/payroll/export/route');
    return GET(new Request(`http://localhost/api/payroll/export?companyId=${companyId}&month=${MONTH}&format=${format}`));
  }

  async function events() {
    const { rows } = await db.query(
      "SELECT metadata FROM public.security_audit_events WHERE organization_id = $1 AND event_type = 'PAYROLL_EXPORTED' ORDER BY occurred_at, id",
      [orgId],
    );
    return rows.map((r) => r.metadata as Record<string, unknown>);
  }

  async function financialFootprint() {
    const { rows } = await db.query(
      `SELECT (SELECT count(*) FROM public.time_bank_entries t JOIN public.employees e ON e.id = t.employee_id WHERE e.organization_id = $1) AS bank,
              (SELECT count(*) FROM public.monthly_timesheets WHERE organization_id = $1) AS sheets`,
      [orgId],
    );
    return rows[0];
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A0903 ${tag}`, slug: `org-a0903-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A0903 ${tag} Ltda`, trade_name: 'Empresa A0903', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branch = await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz A0903', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single());
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 A0903', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00:00', exit_time: '17:00:00',
    }).select('id').single());

    const email = `hr-a0903-${tag}@test.local`;
    const password = 'TestPass123!';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(created.error?.message);
    sessionUserId = created.data.user.id;
    serverClient = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const signed = await serverClient.auth.signInWithPassword({ email, password });
    if (signed.error) throw new Error(signed.error.message);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: sessionUserId, role: 'hr' }).select('id'));
    sessionOrgId = orgId;

    const employee = await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branch.id, work_schedule_id: schedule.id,
      full_name: 'Folha A0903', cpf: cpfFrom(seed + 1), admission_date: '2025-01-02',
    }).select('id').single());
    await single(admin.from('monthly_timesheets').insert({
      organization_id: orgId, company_id: companyId, employee_id: employee.id, reference_month: MONTH,
      period_start: `${MONTH}-01`, period_end: `${MONTH}-30`, time_bank_policy_applied: 'BANK_6M',
      snapshot_json: { branchId: branch.id, branchName: 'Matriz A0903', bankEntries: [], days: [], vacations: [] },
      totals_json: { ...TOTALS, timeBankPolicy: 'BANK_6M' },
      timesheet_hash: 'e'.repeat(64), closed_by_user_id: sessionUserId,
    }).select('id'));
  });

  beforeEach(() => {
    failAudit = false;
    failZip = false;
  });

  afterAll(async () => {
    await db?.end();
  });

  it('falha na geração do arquivo: 500 e nenhum evento de sucesso', async () => {
    failZip = true;
    const res = await exportFile('xlsx');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: 'Falha ao gerar o arquivo da folha.' });
    expect(await events()).toEqual([]);
  });

  it('falha na auditoria: 500 e nenhum arquivo entregue', async () => {
    failAudit = true;
    const res = await exportFile('csv');
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('x-payroll-sha256')).toBeNull();
    expect(await events()).toEqual([]);
  });

  it('duas emissões: dois eventos com hash e tamanho dos bytes entregues, sem movimento financeiro', async () => {
    const before = await financialFootprint();
    const first = await exportFile('csv');
    const second = await exportFile('csv');
    const xlsx = await exportFile('xlsx');
    const bodies = await Promise.all([first, second, xlsx].map(async (r) => Buffer.from(await r.arrayBuffer())));
    const hashes = bodies.map((b) => createHash('sha256').update(b).digest('hex'));

    expect([first, second, xlsx].map((r) => r.status)).toEqual([200, 200, 200]);
    expect([first, second, xlsx].map((r) => r.headers.get('x-payroll-sha256'))).toEqual(hashes);
    expect(hashes[0]).toBe(hashes[1]);

    const logged = await events();
    expect(logged).toHaveLength(3);
    expect(logged.map((e) => e.file_sha256)).toEqual(hashes);
    expect(logged.map((e) => e.byte_size)).toEqual(bodies.map((b) => b.byteLength));
    expect(logged.map((e) => e.format)).toEqual(['csv', 'csv', 'xlsx']);
    expect(await financialFootprint()).toEqual(before);
  });

  it('a RPC exige hash e tamanho válidos e a assinatura antiga não existe mais', async () => {
    const base = {
      p_organization_id: orgId, p_company_id: companyId, p_reference_month: MONTH,
      p_branch_id: null as unknown as string, p_format: 'csv', p_row_count: 1,
    };
    const badHash = await serverClient.rpc('log_payroll_export', { ...base, p_file_sha256: 'xyz', p_byte_size: 10 } as never);
    expect(badHash.error?.message).toContain('INVALID_INPUT');
    const zero = await serverClient.rpc('log_payroll_export', { ...base, p_file_sha256: 'a'.repeat(64), p_byte_size: 0 } as never);
    expect(zero.error?.message).toContain('INVALID_INPUT');
    const legacy = await serverClient.rpc('log_payroll_export', base as never);
    expect(legacy.error).not.toBeNull();

    const { rows } = await db.query(
      "SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'log_payroll_export' AND pronamespace = 'public'::regnamespace",
    );
    expect(rows[0].n).toBe(1);
  });
});
