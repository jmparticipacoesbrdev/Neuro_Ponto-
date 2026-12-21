import 'server-only';
import type { AbsenceCategory, ApprovedAdjustment } from '@/domain/clt';
import type { PunchType } from '@/domain/punch/integrity-hash';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface AdjustmentListItemDTO {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeUserId: string | null;
  adjustmentType: 'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE';
  shiftDate: string;
  requestedPunchedAt: string | null;
  requestedPunchType: PunchType | null;
  targetPunchId: string | null;
  excusedMinutes: number | null;
  absenceCategory: AbsenceCategory | null;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedByUserId: string;
  requestedAt: string;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export function toApprovedDomainAdjustment(row: {
  id: string;
  adjustment_type: string;
  shift_date: string;
  requested_punched_at: string | null;
  requested_punch_type: string | null;
  target_punch_id: string | null;
  excused_minutes: number | null;
  absence_category: string | null;
  time_zone?: string | null;
}): ApprovedAdjustment | null {
  if (row.adjustment_type === 'INCLUDE_PUNCH' && row.requested_punched_at) {
    return {
      id: row.id,
      adjustmentType: 'INCLUDE_PUNCH',
      shiftDate: row.shift_date,
      requestedPunchedAtUtc: row.requested_punched_at,
      requestedPunchType: row.requested_punch_type as PunchType | null,
      ...(row.time_zone ? { timeZone: row.time_zone } : {}),
    };
  }
  if (row.adjustment_type === 'DISREGARD_PUNCH' && row.target_punch_id) {
    return {
      id: row.id,
      adjustmentType: 'DISREGARD_PUNCH',
      shiftDate: row.shift_date,
      targetPunchId: row.target_punch_id,
    };
  }
  if (row.adjustment_type === 'EXCUSED_ABSENCE' && row.absence_category) {
    return {
      id: row.id,
      adjustmentType: 'EXCUSED_ABSENCE',
      shiftDate: row.shift_date,
      excusedMinutes: row.excused_minutes,
      absenceCategory: row.absence_category as AbsenceCategory,
    };
  }
  return null;
}

export async function listEmployeeAdjustments(
  employeeId: string,
  limit = 30,
): Promise<AdjustmentListItemDTO[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('punch_adjustments')
    .select(
      `
      *,
      employees!inner ( full_name, user_id )
    `,
    )
    .eq('employee_id', employeeId)
    .order('requested_at', { ascending: false })
    .limit(limit);

  return (data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: emp.full_name,
      employeeUserId: emp.user_id,
      adjustmentType: row.adjustment_type as AdjustmentListItemDTO['adjustmentType'],
      shiftDate: row.shift_date,
      requestedPunchedAt: row.requested_punched_at,
      requestedPunchType: row.requested_punch_type as PunchType | null,
      targetPunchId: row.target_punch_id,
      excusedMinutes: row.excused_minutes,
      absenceCategory: row.absence_category as AbsenceCategory | null,
      reason: row.reason,
      status: row.status as AdjustmentListItemDTO['status'],
      requestedByUserId: row.requested_by_user_id,
      requestedAt: row.requested_at,
      reviewedByUserId: row.reviewed_by_user_id,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
    };
  });
}

export async function listOrgAdjustments(
  organizationId: string,
  statusFilter?: string,
): Promise<AdjustmentListItemDTO[]> {
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from('punch_adjustments')
    .select(
      `
      *,
      employees!inner ( full_name, user_id )
    `,
    )
    .eq('organization_id', organizationId)
    .order('requested_at', { ascending: false })
    .limit(100);

  if (
    statusFilter &&
    ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(statusFilter)
  ) {
    query = query.eq('status', statusFilter);
  }

  const { data } = await query;

  return (data ?? []).map((row) => {
    const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: emp.full_name,
      employeeUserId: emp.user_id,
      adjustmentType: row.adjustment_type as AdjustmentListItemDTO['adjustmentType'],
      shiftDate: row.shift_date,
      requestedPunchedAt: row.requested_punched_at,
      requestedPunchType: row.requested_punch_type as PunchType | null,
      targetPunchId: row.target_punch_id,
      excusedMinutes: row.excused_minutes,
      absenceCategory: row.absence_category as AbsenceCategory | null,
      reason: row.reason,
      status: row.status as AdjustmentListItemDTO['status'],
      requestedByUserId: row.requested_by_user_id,
      requestedAt: row.requested_at,
      reviewedByUserId: row.reviewed_by_user_id,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
    };
  });
}
