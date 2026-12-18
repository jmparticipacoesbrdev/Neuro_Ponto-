import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { unzipSync, strFromU8 } from 'fflate';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { serializePayrollCsv } from '@/domain/payroll/payroll-export';
import { buildPayrollXlsxParts } from '@/domain/payroll/payroll-xlsx';
import { zipXlsxParts } from '@/infrastructure/payroll/xlsx-zip';
import { getPayrollReport } from '@/infrastructure/repositories/payroll-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

// service_role apenas para montar o cenário (seed); as leituras usam a sessão do usuário (RLS).
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function authed(email: string): Promise<{ userId: string; client: SupabaseClient }> {
  const password = 'TestPass123!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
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

const MONTH = '2026-10';

function totals(overrides: Record<string, number> = {}) {
  return {
    workedClockMinutes: 10_000,
    expectedMinutes: 10_080,
    nightClockMinutes: 0,
    nightExtensionMinutes: 0,
    nightReductionMinutes: 0,
    totalComputedMinutes: 10_000,
    overtime50Minutes: 0,
    overtime100Minutes: 0,
    deficitMinutes: 0,
    excusedMinutes: 0,
    intrajornadaDeficitMinutes: 0,
    incompleteDaysCount: 0,
    adjustedDaysCount: 0,
    standbyMinutes: 0,
    standbyEquivalentPayMinutes: 0,
    activatedWorkedMinutes: 0,
    interjornadaDeficitMinutes: 0,
    openingBankBalanceMinutes: 0,
    closingBankBalanceMinutes: 0,
    payrollOvertime50Minutes: 0,
    payrollOvertime100Minutes: 0,
    payrollDeficitMinutes: 0,
    expiredPayoutMinutes: 0,
    ...overrides,
  };
}

describe('Fase 4A Integration — Exportação de folha (RLS + verbas + arquivos)', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 400_000;

  let orgId: string;
  let companyId: string;
  let matrizId: string;
  let sulId: string;
  let hr: { userId: string; client: SupabaseClient };
  let outsiderHr: { userId: string; client: SupabaseClient };
  let employeeUser: { userId: string; client: SupabaseClient };
  const employeeIds: Record<'ana' | 'bruno' | 'carla', string> = { ana: '', bruno: '', carla: '' };

  type Row = { id: string; name?: string };
  async function insertOrThrow<T extends Row | Row[] = Row>(
    promise: PromiseLike<{ data: unknown; error: { message: string } | null }>,
  ): Promise<T> {
    const { data, error } = await promise;
    if (error || !data) throw new Error(error?.message ?? 'insert vazio');
    return data as T;
  }

  beforeAll(async () => {
    const org = await insertOrThrow(
      admin.from('organizations').insert({ name: `Org 4A ${tag}`, slug: `org-4a-${tag}` }).select('id').single(),
    );
    orgId = org.id;
    const company = await insertOrThrow(
      admin
        .from('companies')
        .insert({
          organization_id: orgId,
          legal_name: `Empresa 4A ${tag} Ltda`,
          trade_name: 'Empresa 4A',
          cnpj: cnpjFrom(seed),
          time_bank_policy: 'BANK_6M',
        })
        .select('id')
        .single(),
    );
    companyId = company.id;
    const branches = await insertOrThrow<Row[]>(
      admin
        .from('branches')
        .insert([
          { organization_id: orgId, company_id: companyId, name: 'Matriz 4A', geofence_mode: 'NONE' },
          { organization_id: orgId, company_id: companyId, name: 'Filial Sul 4A', geofence_mode: 'NONE' },
        ])
        .select('id, name'),
    );
    matrizId = branches.find((b) => b.name === 'Matriz 4A')!.id;
    sulId = branches.find((b) => b.name === 'Filial Sul 4A')!.id;
    const schedule = await insertOrThrow(
      admin
        .from('work_schedules')
        .insert({
          organization_id: orgId,
          name: '5x2 4A',
          schedule_type: '5x2',
          daily_expected_minutes: 480,
          break_minutes: 60,
          entry_time: '08:00:00',
          exit_time: '17:00:00',
        })
        .select('id')
        .single(),
    );

    hr = await authed(`hr-4a-${tag}@test.local`);
    employeeUser = await authed(`emp-4a-${tag}@test.local`);
    outsiderHr = await authed(`hr-out-4a-${tag}@test.local`);

    const outsiderOrg = await insertOrThrow(
      admin.from('organizations').insert({ name: `Org 4A out ${tag}`, slug: `org-4a-out-${tag}` }).select('id').single(),
    );
    await insertOrThrow(
      admin
        .from('organization_members')
        .insert([
          { organization_id: orgId, user_id: hr.userId, role: 'hr' },
          { organization_id: orgId, user_id: employeeUser.userId, role: 'employee' },
          { organization_id: outsiderOrg.id, user_id: outsiderHr.userId, role: 'hr' },
        ])
        .select('id'),
    );

    const people = [
      { key: 'ana', name: 'Ana 4A', branch: matrizId, user: employeeUser.userId },
      { key: 'bruno', name: 'Bruno 4A', branch: sulId, user: null },
      { key: 'carla', name: 'Carla 4A', branch: matrizId, user: null },
    ] as const;
    for (const [i, p] of people.entries()) {
      const row = await insertOrThrow(
        admin
          .from('employees')
          .insert({
            organization_id: orgId,
            company_id: companyId,
            branch_id: p.branch,
            work_schedule_id: schedule.id,
            user_id: p.user,
            full_name: p.name,
            cpf: cpfFrom(seed + 10 + i),
            admission_date: '2024-11-20',
            esocial_registration: p.key === 'ana' ? '=MAT-ANA' : null,
          })
          .select('id')
          .single(),
      );
      employeeIds[p.key] = row.id;
    }

    // Férias da Ana: abono pecuniário de 10 dias iniciando na competência, aprovadas antes do
    // fechamento (A09-01: aprovar depois de fechar é recusado). O espelho é legado, sem `vacations`.
    await insertOrThrow(
      admin
        .from('vacation_requests')
        .insert({
          organization_id: orgId,
          company_id: companyId,
          employee_id: employeeIds.ana,
          acquisition_start: '2024-11-20',
          acquisition_end: '2025-11-19',
          concession_limit: '2026-11-19',
          start_date: `${MONTH}-20`,
          end_date: `${MONTH}-29`,
          days_count: 10,
          abono_pecuniario_days: 10,
          status: 'APPROVED',
          requested_by_user_id: hr.userId,
          reviewed_by_user_id: hr.userId,
          reviewed_at: new Date().toISOString(),
        })
        .select('id')
        .single(),
    );

    const sheet = (key: 'ana' | 'bruno', branchName: string, t: Record<string, number>, bank: unknown[]) => ({
      organization_id: orgId,
      company_id: companyId,
      employee_id: employeeIds[key],
      reference_month: MONTH,
      period_start: `${MONTH}-01`,
      period_end: `${MONTH}-31`,
      time_bank_policy_applied: 'BANK_6M',
      snapshot_json: {
        branchName,
        bankEntries: bank,
        days: [
          { shiftDate: `${MONTH}-20`, status: 'VACATION' },
          { shiftDate: `${MONTH}-21`, status: 'OK' },
        ],
      },
      totals_json: { ...totals(t), timeBankPolicy: 'BANK_6M' },
      timesheet_hash: 'a'.repeat(64),
      closed_by_user_id: hr.userId,
    });
    await insertOrThrow(
      admin
        .from('monthly_timesheets')
        .insert([
          sheet(
            'ana',
            'Matriz 4A',
            {
              overtime50Minutes: 120,
              overtime100Minutes: 60,
              deficitMinutes: 504,
              payrollOvertime50Minutes: 90,
              payrollOvertime100Minutes: 60,
              expiredPayoutMinutes: 90,
              closingBankBalanceMinutes: 30,
              intrajornadaDeficitMinutes: 20,
            },
            [
              { entry_type: 'DEBIT', minutes: -504 },
              { entry_type: 'EXPIRATION_PAYOUT', minutes: -90 },
              { entry_type: 'CREDIT', minutes: 120 },
            ],
          ),
          sheet('bruno', 'Filial Sul 4A', { nightClockMinutes: 420, nightReductionMinutes: 60 }, []),
        ])
        .select('id'),
    );

  });

  it('RH consolida verbas dos espelhos fechados e aponta quem ainda não fechou', async () => {
    serverClient = hr.client;
    const report = await getPayrollReport({
      organizationId: orgId,
      companyId,
      referenceMonth: MONTH,
      branchId: null,
    });
    expect(report).not.toBeNull();
    expect(report!.lines.map((l) => l.employeeName)).toEqual(['Bruno 4A', 'Ana 4A']);
    const ana = report!.lines.find((l) => l.employeeName === 'Ana 4A')!;
    expect(ana.verbas).toMatchObject({
      HE50: 0,
      HE100: 60,
      BH_EXP: 90,
      BH_CRED: 120,
      BH_DEB: 504,
      BH_SALDO: 30,
      FERIAS_DIAS: 1,
      ABONO_PEC_DIAS: 10,
    });
    const bruno = report!.lines.find((l) => l.employeeName === 'Bruno 4A')!;
    expect(bruno.verbas).toMatchObject({ ADN: 420, RHN: 60 });
    expect(report!.openEmployees.map((e) => e.fullName)).toEqual(['Carla 4A']);
    expect(report!.kpis).toMatchObject({
      closedTimesheetsCount: 2,
      openTimesheetsCount: 1,
      absenteeismPercent: 2.5,
      overtimeTotalMinutes: 180,
      intrajornadaAlerts: 1,
    });
  });

  it('filtra por filial e recusa filial de outra empresa', async () => {
    serverClient = hr.client;
    const sul = await getPayrollReport({
      organizationId: orgId,
      companyId,
      referenceMonth: MONTH,
      branchId: sulId,
    });
    expect(sul!.lines.map((l) => l.employeeName)).toEqual(['Bruno 4A']);
    expect(sul!.openEmployees).toEqual([]);
    expect(sul!.branch).toEqual({ id: sulId, name: 'Filial Sul 4A' });

    const foreign = await getPayrollReport({
      organizationId: orgId,
      companyId,
      referenceMonth: MONTH,
      branchId: randomUUID(),
    });
    expect(foreign).toBeNull();
  });

  it('RLS: RH de outra organização não enxerga a empresa; colaborador só vê o próprio espelho', async () => {
    serverClient = outsiderHr.client;
    expect(
      await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: MONTH, branchId: null }),
    ).toBeNull();

    serverClient = employeeUser.client;
    const { data } = await employeeUser.client
      .from('monthly_timesheets')
      .select('employee_id')
      .eq('company_id', companyId);
    expect((data ?? []).map((r) => r.employee_id)).toEqual([employeeIds.ana]);
  });

  it('gera CSV Excel-BR e XLSX válido (ZIP com abas Folha/Resumo)', async () => {
    serverClient = hr.client;
    const report = (await getPayrollReport({
      organizationId: orgId,
      companyId,
      referenceMonth: MONTH,
      branchId: null,
    }))!;

    const csv = serializePayrollCsv(report.lines, { companyCnpj: report.company.cnpj, referenceMonth: MONTH });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(`'=MAT-ANA`);
    expect(csv.split('\r\n')).toHaveLength(4);

    const bytes = zipXlsxParts(
      buildPayrollXlsxParts(report.lines, report.kpis, {
        companyLegalName: report.company.legalName,
        companyCnpj: report.company.cnpj,
        referenceMonth: MONTH,
        branchName: null,
        generatedAtIso: '2026-12-16T00:00:00.000Z',
      }),
    );
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const files = unzipSync(bytes);
    expect(Object.keys(files)[0]).toBe('[Content_Types].xml');
    expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain('Bruno 4A');
    expect(strFromU8(files['xl/worksheets/sheet2.xml']!)).toContain('Espelhos não fechados');

    // A09-02: por rubrica de horas, a soma das linhas do CSV é igual ao total do Resumo do XLSX.
    const [head, ...rows] = csv.slice(1).trimEnd().split('\r\n').map((r) => r.split(';'));
    const resumo = new Map(
      [...strFromU8(files['xl/worksheets/sheet2.xml']!).matchAll(/<row[^>]*>(.*?)<\/row>/g)]
        .map(([, row]) => [...row!.matchAll(/<c [^>]*?>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)].map(([, t, v]) => t ?? v ?? ''))
        .filter((cells) => cells.length === 4 && cells[0] !== 'Verba')
        .map((cells) => [cells[0]!, Math.round(Number(cells[2]) * 100)]),
    );
    expect(resumo.size).toBeGreaterThan(0);
    for (const [code, centi] of resumo) {
      const idx = head!.indexOf(code);
      const csvCenti = rows.reduce((acc, r) => acc + Math.round(Number(r[idx]!.replace(',', '.')) * 100), 0);
      expect(csvCenti, code).toBe(centi);
    }
  });
});
