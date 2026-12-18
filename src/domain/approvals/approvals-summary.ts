import 'server-only';

export type ApprovalItemKind = 'ADJUSTMENT' | 'VACATION';

export interface PendingApprovalItem {
  kind: ApprovalItemKind;
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  branchId: string;
  branchName: string;
  createdAt: string;
  summary: string;
  reason: string;
  status: string;
}

export interface ApprovalsCountSummary {
  pendingAdjustments: number;
  pendingVacations: number;
  unsignedTimesheets: number;
  totalPendingReviews: number;
  totalActionable: number;
}

export interface PendingQueueFilter {
  branchId: string;
  kind: 'ALL' | ApprovalItemKind;
  query: string;
}

export interface ExportHistoryEntry {
  id: string;
  category: 'PAYROLL' | 'FISCAL';
  format: string;
  referenceLabel: string;
  companyName: string;
  actorLabel: string;
  exportedAt: string;
  fileHash: string | null;
  recordCount: number | null;
}

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function buildPendingQueue(
  adjustments: readonly PendingApprovalItem[],
  vacations: readonly PendingApprovalItem[],
): PendingApprovalItem[] {
  return [...adjustments, ...vacations].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function filterPendingQueue(
  items: readonly PendingApprovalItem[],
  filter: PendingQueueFilter,
): PendingApprovalItem[] {
  const q = normalizeSearch(filter.query);
  const digits = filter.query.replace(/\D/g, '');

  return items.filter((item) => {
    if (filter.branchId !== 'ALL' && item.branchId !== filter.branchId) {
      return false;
    }
    if (filter.kind !== 'ALL' && item.kind !== filter.kind) {
      return false;
    }
    if (q.length > 0) {
      const nameMatch = normalizeSearch(item.employeeName).includes(q);
      const summaryMatch = normalizeSearch(item.summary).includes(q);
      const cpfMatch = digits.length > 0 && item.employeeCpf.replace(/\D/g, '').includes(digits);
      if (!nameMatch && !summaryMatch && !cpfMatch) {
        return false;
      }
    }
    return true;
  });
}

export function summarizeApprovalsCounts(input: {
  pendingAdjustments: number;
  pendingVacations: number;
  unsignedTimesheets: number;
}): ApprovalsCountSummary {
  const totalPendingReviews = input.pendingAdjustments + input.pendingVacations;
  return {
    pendingAdjustments: input.pendingAdjustments,
    pendingVacations: input.pendingVacations,
    unsignedTimesheets: input.unsignedTimesheets,
    totalPendingReviews,
    totalActionable: totalPendingReviews + input.unsignedTimesheets,
  };
}

export function buildExportHistory(
  payrollExports: readonly ExportHistoryEntry[],
  fiscalExports: readonly ExportHistoryEntry[],
): ExportHistoryEntry[] {
  return [...payrollExports, ...fiscalExports].sort((a, b) =>
    b.exportedAt.localeCompare(a.exportedAt),
  );
}
