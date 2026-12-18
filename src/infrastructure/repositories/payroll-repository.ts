import 'server-only';
import {
  buildPayrollLines,
  computeManagementKpis,
  type ManagementKpis,
  type PayrollLine,
  type PayrollSheetSource,
  type PayrollTimesheetStatus,
} from '@/domain/payroll/payroll-export';
import { computeVacationAlerts, type VacationAlert } from '@/domain/payroll/vacation-alerts';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { readAll } from './complete-read';
import { getMonthPeriodBounds } from './timesheets-repository';

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface PayrollReportFilter {
  organizationId: string;
  companyId: string;
  referenceMonth: string;
  branchId: string | null;
}

export interface PayrollReport {
  company: { id: string; legalName: string; cnpj: string };
  branch: { id: string; name: string } | null;
  referenceMonth: string;
  lines: PayrollLine[];
  kpis: ManagementKpis;
  openEmployees: { employeeId: string; fullName: string }[];
  vacationAlerts: VacationAlert[];
}

export interface PayrollFilterOptions {
  companies: { id: string; legalName: string; cnpj: string }[];
  branches: { id: string; companyId: string; name: string }[];
}

const VACATION_WARNING_DAYS = 60;

function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export async function listPayrollFilterOptions(organizationId: string): Promise<PayrollFilterOptions> {
  const db = await createSupabaseServerClient();
  const [companies, branches] = await Promise.all([
    db
      .from('companies')
      .select('id, legal_name, cnpj')
      .eq('organization_id', organizationId)
      .order('legal_name'),
    db
      .from('branches')
      .select('id, company_id, name')
      .eq('organization_id', organizationId)
      .order('name'),
  ]);
  if (companies.error || branches.error) {
    throw new Error('Falha ao carregar empresas e filiais.');
  }
  return {
    companies: (companies.data ?? []).map((c) => ({
      id: c.id,
      legalName: c.legal_name,
      cnpj: c.cnpj.trim(),
    })),
    branches: (branches.data ?? []).map((b) => ({ id: b.id, companyId: b.company_id, name: b.name })),
  };
}

async function loadCompanyAndBranch(db: Client, filter: PayrollReportFilter) {
  const [company, branch] = await Promise.all([
    db
      .from('companies')
      .select('id, legal_name, cnpj')
      .eq('organization_id', filter.organizationId)
      .eq('id', filter.companyId)
      .maybeSingle(),
    filter.branchId
      ? db
          .from('branches')
          .select('id, name')
          .eq('organization_id', filter.organizationId)
          .eq('company_id', filter.companyId)
          .eq('id', filter.branchId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (company.error || branch.error) throw new Error('Falha ao carregar a empresa.');
  return { company: company.data, branch: branch.data };
}

/**
 * Relatório de folha da competência a partir dos espelhos FECHADOS, lido com a sessão do
 * usuário (RLS). Retorna null quando a empresa/filial não pertence à organização ativa.
 */
export async function getPayrollReport(filter: PayrollReportFilter): Promise<PayrollReport | null> {
  const db = await createSupabaseServerClient();
  const { company, branch } = await loadCompanyAndBranch(db, filter);
  if (!company || (filter.branchId && !branch)) return null;

  const { periodStart, periodEnd } = getMonthPeriodBounds(filter.referenceMonth);

  const [allSheets, employees, vacations] = await Promise.all([
    readAll((from, to) =>
      db
        .from('monthly_timesheets')
        .select(
          'id, employee_id, status, reference_month, period_start, period_end, totals_json, snapshot_json, employees!inner ( full_name, cpf, esocial_registration, branch_id )',
          { count: 'exact' },
        )
        .eq('organization_id', filter.organizationId)
        .eq('company_id', filter.companyId)
        .eq('reference_month', filter.referenceMonth)
        .order('id')
        .range(from, to),
    ),
    readAll((from, to) => {
      let query = db
        .from('employees')
        .select('id, full_name, admission_date, terminated_at', { count: 'exact' })
        .eq('organization_id', filter.organizationId)
        .eq('company_id', filter.companyId)
        .lte('admission_date', periodEnd)
        .or(`terminated_at.is.null,terminated_at.gte.${periodStart}`);
      if (filter.branchId) query = query.eq('branch_id', filter.branchId);
      return query.order('id').range(from, to);
    }),
    readAll((from, to) =>
      db
        .from('vacation_requests')
        .select(
          'id, employee_id, acquisition_start, start_date, end_date, days_count, abono_pecuniario_days, entitled_days',
          { count: 'exact' },
        )
        .eq('organization_id', filter.organizationId)
        .eq('company_id', filter.companyId)
        .eq('status', 'APPROVED')
        .order('id')
        .range(from, to),
    ),
  ]);

  // A05-01: o espelho fechado pertence à filial gravada no fechamento, não à filial atual
  // do colaborador (que pode ter sido transferido depois). Espelhos antigos sem branchId
  // caem na filial atual.
  const sheets = filter.branchId
    ? allSheets.filter((s) => {
        const snapshot = s.snapshot_json as Record<string, unknown> | null;
        const closedBranch =
          snapshot && typeof snapshot.branchId === 'string' ? snapshot.branchId : s.employees.branch_id;
        return closedBranch === filter.branchId;
      })
    : allSheets;

  const sources: PayrollSheetSource[] = sheets.map((s) => {
    const snapshot = s.snapshot_json as Record<string, unknown> | null;
    const branchName =
      snapshot && typeof snapshot.branchName === 'string' ? snapshot.branchName : '';
    return {
      timesheetId: s.id,
      employeeId: s.employee_id,
      employeeName: s.employees.full_name,
      employeeCpf: s.employees.cpf.trim(),
      esocialRegistration: s.employees.esocial_registration,
      branchName,
      referenceMonth: s.reference_month,
      periodStart: s.period_start,
      periodEnd: s.period_end,
      status: s.status as PayrollTimesheetStatus,
      totals: s.totals_json,
      snapshot: s.snapshot_json,
    };
  });

  const lines = buildPayrollLines(
    sources,
    vacations.map((v) => ({
      employeeId: v.employee_id,
      startDate: v.start_date,
      abonoPecuniarioDays: v.abono_pecuniario_days,
    })),
  );

  const closed = new Set(allSheets.map((s) => s.employee_id));
  const openEmployees = employees
    .filter((e) => !closed.has(e.id))
    .map((e) => ({ employeeId: e.id, fullName: e.full_name }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'pt-BR'));

  const vacationAlerts = computeVacationAlerts(
    employees.map((e) => ({
      employeeId: e.id,
      employeeName: e.full_name,
      admissionDate: e.admission_date,
      terminatedAt: e.terminated_at,
    })),
    vacations.map((v) => ({
      employeeId: v.employee_id,
      acquisitionStart: v.acquisition_start,
      endDate: v.end_date,
      daysCount: v.days_count,
      abonoPecuniarioDays: v.abono_pecuniario_days,
      entitledDays: v.entitled_days,
    })),
    todayInSaoPaulo(),
    VACATION_WARNING_DAYS,
  );

  return {
    company: { id: company.id, legalName: company.legal_name, cnpj: company.cnpj.trim() },
    branch: branch ? { id: branch.id, name: branch.name } : null,
    referenceMonth: filter.referenceMonth,
    lines,
    kpis: computeManagementKpis(lines, { openTimesheetsCount: openEmployees.length }),
    openEmployees,
    vacationAlerts,
  };
}

export class PayrollAuditError extends Error {
  constructor() {
    super('Falha ao registrar a auditoria da exportação.');
    this.name = 'PayrollAuditError';
  }
}

/**
 * Registra PAYROLL_EXPORTED (RPC com a sessão do usuário) para um arquivo JÁ gerado, com o
 * SHA-256 e o tamanho dos bytes que serão entregues (A09-03). Sem auditoria, sem arquivo.
 */
export async function logPayrollExport(input: {
  organizationId: string;
  companyId: string;
  referenceMonth: string;
  branchId: string | null;
  format: 'csv' | 'xlsx';
  rowCount: number;
  fileSha256: string;
  byteSize: number;
}): Promise<string> {
  const db = await createSupabaseServerClient();
  const { data, error } = await db.rpc('log_payroll_export', {
    p_organization_id: input.organizationId,
    p_company_id: input.companyId,
    p_reference_month: input.referenceMonth,
    p_branch_id: input.branchId as string,
    p_format: input.format,
    p_row_count: input.rowCount,
    p_file_sha256: input.fileSha256,
    p_byte_size: input.byteSize,
  });
  if (error || typeof data !== 'string') throw new PayrollAuditError();
  return data;
}
