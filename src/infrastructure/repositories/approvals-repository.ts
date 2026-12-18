import 'server-only';
import {
  buildExportHistory,
  buildPendingQueue,
  summarizeApprovalsCounts,
  type ApprovalsCountSummary,
  type ExportHistoryEntry,
  type PendingApprovalItem,
} from '@/domain/approvals/approvals-summary';
import { listSecurityAuditEvents } from '@/infrastructure/repositories/audit-repository';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface UnsignedTimesheetItemDTO {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  companyId: string;
  companyName: string;
  branchId: string;
  branchName: string;
  referenceMonth: string;
  closedAt: string;
}

export interface ApprovalHistoryItemDTO {
  kind: 'ADJUSTMENT' | 'VACATION';
  id: string;
  employeeName: string;
  branchName: string;
  summary: string;
  status: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface ApprovalsHubData {
  counts: ApprovalsCountSummary;
  branches: Array<{ id: string; name: string }>;
  pendingQueue: PendingApprovalItem[];
  unsignedTimesheets: UnsignedTimesheetItemDTO[];
  recentHistory: ApprovalHistoryItemDTO[];
}

function formatAdjustmentSummary(row: {
  adjustment_type: string;
  shift_date: string;
  absence_category: string | null;
}): string {
  if (row.adjustment_type === 'INCLUDE_PUNCH') {
    return `Inclusão de batida em ${row.shift_date}`;
  }
  if (row.adjustment_type === 'DISREGARD_PUNCH') {
    return `Desconsideração de batida em ${row.shift_date}`;
  }
  return `Abono (${row.absence_category ?? 'OUTRO'}) em ${row.shift_date}`;
}

export async function getPendingApprovalsCount(organizationId: string): Promise<number> {
  const supabase = await createSupabaseServerClient();
  const [adjRes, vacRes] = await Promise.all([
    supabase
      .from('punch_adjustments')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('status', 'PENDING'),
    supabase
      .from('vacation_requests')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('status', 'PENDING'),
  ]);
  return (adjRes.count ?? 0) + (vacRes.count ?? 0);
}

export async function getApprovalsHubData(organizationId: string): Promise<ApprovalsHubData> {
  const supabase = await createSupabaseServerClient();

  const [adjPendingRes, vacPendingRes, unsignedRes, adjHistoryRes, vacHistoryRes, branchesRes] =
    await Promise.all([
      supabase
        .from('punch_adjustments')
        .select(
          `
          id,
          employee_id,
          adjustment_type,
          shift_date,
          absence_category,
          reason,
          status,
          requested_at,
          employees!inner (
            full_name,
            cpf,
            branch_id,
            branches!inner ( name )
          )
        `,
        )
        .eq('organization_id', organizationId)
        .eq('status', 'PENDING')
        .order('requested_at', { ascending: true })
        .limit(100),
      supabase
        .from('vacation_requests')
        .select(
          `
          id,
          employee_id,
          start_date,
          end_date,
          days_count,
          abono_pecuniario_days,
          acquisition_start,
          acquisition_end,
          status,
          requested_at,
          employees!inner (
            full_name,
            cpf,
            branch_id,
            branches!inner ( name )
          )
        `,
        )
        .eq('organization_id', organizationId)
        .eq('status', 'PENDING')
        .order('requested_at', { ascending: true })
        .limit(100),
      supabase
        .from('monthly_timesheets')
        .select(
          `
          id,
          employee_id,
          company_id,
          reference_month,
          closed_at,
          employees!inner (
            full_name,
            cpf,
            branch_id,
            branches!inner ( name ),
            companies!inner ( trade_name, legal_name )
          )
        `,
        )
        .eq('organization_id', organizationId)
        .eq('status', 'CLOSED')
        .is('signed_at', null)
        .order('closed_at', { ascending: false })
        .limit(100),
      supabase
        .from('punch_adjustments')
        .select(
          `
          id,
          adjustment_type,
          shift_date,
          absence_category,
          status,
          reviewed_at,
          review_note,
          employees!inner ( full_name, branches!inner ( name ) )
        `,
        )
        .eq('organization_id', organizationId)
        .in('status', ['APPROVED', 'REJECTED'])
        .order('reviewed_at', { ascending: false })
        .limit(30),
      supabase
        .from('vacation_requests')
        .select(
          `
          id,
          start_date,
          end_date,
          days_count,
          status,
          reviewed_at,
          review_note,
          employees!inner ( full_name, branches!inner ( name ) )
        `,
        )
        .eq('organization_id', organizationId)
        .in('status', ['APPROVED', 'REJECTED'])
        .order('reviewed_at', { ascending: false })
        .limit(30),
      supabase
        .from('branches')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('active', true)
        .order('name', { ascending: true }),
    ]);

  const pendingAdjustments: PendingApprovalItem[] = (adjPendingRes.data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    return {
      kind: 'ADJUSTMENT',
      id: row.id,
      employeeId: row.employee_id,
      employeeName: emp.full_name,
      employeeCpf: emp.cpf.trim(),
      branchId: emp.branch_id,
      branchName: branch.name,
      createdAt: row.requested_at,
      summary: formatAdjustmentSummary(row),
      reason: row.reason,
      status: row.status,
    };
  });

  const pendingVacations: PendingApprovalItem[] = (vacPendingRes.data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    const sellLabel = row.abono_pecuniario_days > 0 ? ` + ${row.abono_pecuniario_days}d abono` : '';
    return {
      kind: 'VACATION',
      id: row.id,
      employeeId: row.employee_id,
      employeeName: emp.full_name,
      employeeCpf: emp.cpf.trim(),
      branchId: emp.branch_id,
      branchName: branch.name,
      createdAt: row.requested_at,
      summary: `Férias ${row.start_date} a ${row.end_date} (${row.days_count}d${sellLabel})`,
      reason: `Período aquisitivo ${row.acquisition_start} a ${row.acquisition_end}`,
      status: row.status,
    };
  });

  const unsignedTimesheets: UnsignedTimesheetItemDTO[] = (unsignedRes.data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    const company = Array.isArray(emp.companies) ? emp.companies[0]! : emp.companies;
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: emp.full_name,
      employeeCpf: emp.cpf.trim(),
      companyId: row.company_id,
      companyName: company.trade_name || company.legal_name,
      branchId: emp.branch_id,
      branchName: branch.name,
      referenceMonth: row.reference_month,
      closedAt: row.closed_at,
    };
  });

  const adjHistory: ApprovalHistoryItemDTO[] = (adjHistoryRes.data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    return {
      kind: 'ADJUSTMENT',
      id: row.id,
      employeeName: emp.full_name,
      branchName: branch.name,
      summary: formatAdjustmentSummary(row),
      status: row.status,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
    };
  });

  const vacHistory: ApprovalHistoryItemDTO[] = (vacHistoryRes.data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    return {
      kind: 'VACATION',
      id: row.id,
      employeeName: emp.full_name,
      branchName: branch.name,
      summary: `Férias ${row.start_date} a ${row.end_date} (${row.days_count}d)`,
      status: row.status,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
    };
  });

  const recentHistory = [...adjHistory, ...vacHistory]
    .sort((a, b) => (b.reviewedAt ?? '').localeCompare(a.reviewedAt ?? ''))
    .slice(0, 40);

  return {
    counts: summarizeApprovalsCounts({
      pendingAdjustments: pendingAdjustments.length,
      pendingVacations: pendingVacations.length,
      unsignedTimesheets: unsignedTimesheets.length,
    }),
    branches: branchesRes.data ?? [],
    pendingQueue: buildPendingQueue(pendingAdjustments, pendingVacations),
    unsignedTimesheets,
    recentHistory,
  };
}

export async function getUnifiedExportHistory(
  organizationId: string,
): Promise<ExportHistoryEntry[]> {
  const supabase = await createSupabaseServerClient();

  const [auditPage, fiscalRes] = await Promise.all([
    listSecurityAuditEvents({
      organizationId,
      eventType: 'PAYROLL_EXPORTED',
      fromIso: null,
      toIso: null,
      cursor: null,
    }).catch(() => ({ events: [], nextCursor: null, names: {} as Record<string, string> })),
    supabase
      .from('fiscal_export_logs')
      .select(
        'id, export_type, period_start, period_end, record_count, file_sha256, exported_at, companies!inner(trade_name, legal_name)',
      )
      .eq('organization_id', organizationId)
      .order('exported_at', { ascending: false })
      .limit(50),
  ]);

  const payrollExports: ExportHistoryEntry[] = auditPage.events.map((e) => {
    const format = typeof e.metadata.format === 'string' ? e.metadata.format.toUpperCase() : 'CSV';
    const refMonth =
      typeof e.metadata.reference_month === 'string' ? e.metadata.reference_month : 'Competência';
    const fileHash =
      typeof e.metadata.file_sha256 === 'string'
        ? e.metadata.file_sha256
        : typeof e.metadata.file_hash === 'string'
          ? e.metadata.file_hash
          : null;
    const count =
      typeof e.metadata.employee_count === 'number' ? e.metadata.employee_count : null;
    const companyName = e.companyId ? (auditPage.names[e.companyId] ?? 'Empresa') : 'Organização';

    return {
      id: e.id,
      category: 'PAYROLL',
      format,
      referenceLabel: refMonth,
      companyName,
      actorLabel: e.actorEmail ?? 'Usuário',
      exportedAt: e.occurredAt,
      fileHash,
      recordCount: count,
    };
  });

  const fiscalExports: ExportHistoryEntry[] = (fiscalRes.data ?? []).map((row) => {
    const company = Array.isArray(row.companies) ? row.companies[0]! : row.companies;
    return {
      id: row.id,
      category: 'FISCAL',
      format: row.export_type,
      referenceLabel: `${row.period_start} a ${row.period_end}`,
      companyName: company.trade_name || company.legal_name,
      actorLabel: 'Exportação Fiscal',
      exportedAt: row.exported_at,
      fileHash: row.file_sha256.trim(),
      recordCount: row.record_count,
    };
  });

  return buildExportHistory(payrollExports, fiscalExports);
}
