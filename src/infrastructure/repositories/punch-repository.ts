import 'server-only';
import {
  calculateDay,
  type ApprovedAdjustment,
  type DailyCalculationResult,
  type PunchEvent,
  type WorkSchedule,
  type WorkScheduleConfig,
} from '@/domain/clt';
import { previousDate, resolveCurrentShift } from '@/domain/clt/current-shift';
import type { LocationVerification } from '@/domain/clt';
import {
  effectiveVerificationMethods,
  type PunchVerificationMethod,
} from '@/domain/security/network-proof';
import type { GeofenceStatus, PunchType } from '@/domain/punch/integrity-hash';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import {
  listEmployeeAdjustments,
  toApprovedDomainAdjustment,
  type AdjustmentListItemDTO,
} from './adjustments-repository';
import { loadPunchTimeZones } from './punch-time-zones';

export interface PunchReceiptDTO {
  id: string;
  organization_id: string;
  company_id: string;
  company_legal_name: string;
  company_cnpj: string;
  branch_id: string;
  branch_name: string;
  branch_timezone: string;
  employee_id: string;
  employee_full_name: string;
  employee_cpf: string;
  nsr: number;
  punched_at: string;
  punch_type: PunchType | null;
  source: 'WEB' | 'MOBILE' | 'TOTEM';
  geofence_mode_applied: 'STRICT' | 'AUDIT' | 'NONE';
  geofence_status: GeofenceStatus;
  distance_meters: number | null;
  integrity_hash: string;
  location_verification?: LocationVerification | null;
  idempotent_replay?: boolean;
}

export interface EmployeeSelfProfileDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  companyId: string;
  companyLegalName: string;
  companyCnpj: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  effectiveGeofenceMode: 'STRICT' | 'AUDIT' | 'NONE';
  /** Métodos aceitos para comprovar o local (vazio quando o modo é NONE). */
  verificationMethods: PunchVerificationMethod[];
  geofenceRadiusMeters: number | null;
  scheduleName: string;
  schedule: WorkSchedule;
}

export interface PanelEmployeeDailySummaryDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  branchName: string;
  branchTimezone: string;
  scheduleName: string;
  calculation: DailyCalculationResult;
}

export interface RejectedAttemptDTO {
  id: string;
  attemptedAt: string;
  employeeName: string;
  branchName: string;
  reason: 'LOCATION_REQUIRED' | 'OUT_OF_GEOFENCE';
  distanceMeters: number | null;
  effectiveDistanceMeters: number | null;
  accuracyMeters: number | null;
  geofenceRadiusMeters: number;
}

function getLocalDateString(now: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

function parseSchedule(row: {
  schedule_type: string;
  daily_expected_minutes: number;
  break_minutes: number;
  entry_time: string | null;
  exit_time: string | null;
  tolerance_per_punch_minutes: number;
  tolerance_daily_minutes: number;
  config: unknown;
}): WorkSchedule {
  const rawConfig =
    row.config && typeof row.config === 'object' && !Array.isArray(row.config)
      ? (row.config as WorkScheduleConfig)
      : {};

  return {
    scheduleType: row.schedule_type as WorkSchedule['scheduleType'],
    dailyExpectedMinutes: row.daily_expected_minutes,
    breakMinutes: row.break_minutes,
    entryTime: row.entry_time ? row.entry_time.slice(0, 5) : null,
    exitTime: row.exit_time ? row.exit_time.slice(0, 5) : null,
    tolerancePerPunchMinutes: row.tolerance_per_punch_minutes,
    toleranceDailyMinutes: row.tolerance_daily_minutes,
    config: rawConfig,
  };
}

export async function getSelfEmployeeDashboard(organizationId: string, userId: string): Promise<{
  profile: EmployeeSelfProfileDTO | null;
  todayDate: string;
  /** Data do turno em andamento; difere de todayDate num turno iniciado ontem. */
  shiftDate: string;
  todayPunches: PunchReceiptDTO[];
  todayCalculation: DailyCalculationResult | null;
  adjustments: AdjustmentListItemDTO[];
}> {
  const supabase = await createSupabaseServerClient();

  const { data: empRow } = await supabase
    .from('employees')
    .select(
      `
      id,
      full_name,
      cpf,
      geofence_mode_override,
      punch_verification_methods_override,
      companies!inner (
        id,
        legal_name,
        cnpj
      ),
      branches!inner (
        id,
        name,
        timezone,
        geofence_mode,
        geofence_radius_meters,
        punch_verification_methods
      ),
      work_schedules!inner (
        name,
        schedule_type,
        daily_expected_minutes,
        break_minutes,
        entry_time,
        exit_time,
        tolerance_per_punch_minutes,
        tolerance_daily_minutes,
        config
      )
    `,
    )
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();

  if (!empRow) {
    return {
      profile: null,
      todayDate: getLocalDateString(new Date(), 'America/Sao_Paulo'),
      shiftDate: getLocalDateString(new Date(), 'America/Sao_Paulo'),
      todayPunches: [],
      todayCalculation: null,
      adjustments: [],
    };
  }

  const company = Array.isArray(empRow.companies) ? empRow.companies[0]! : empRow.companies;
  const branch = Array.isArray(empRow.branches) ? empRow.branches[0]! : empRow.branches;
  const schedRow = Array.isArray(empRow.work_schedules)
    ? empRow.work_schedules[0]!
    : empRow.work_schedules;

  const schedule = parseSchedule(schedRow);
  const profile: EmployeeSelfProfileDTO = {
    employeeId: empRow.id,
    fullName: empRow.full_name,
    cpf: empRow.cpf.trim(),
    companyId: company.id,
    companyLegalName: company.legal_name,
    companyCnpj: company.cnpj.trim(),
    branchId: branch.id,
    branchName: branch.name,
    branchTimezone: branch.timezone,
    effectiveGeofenceMode: (empRow.geofence_mode_override ??
      branch.geofence_mode) as 'STRICT' | 'AUDIT' | 'NONE',
    verificationMethods: effectiveVerificationMethods(
      (empRow.geofence_mode_override ?? branch.geofence_mode) as 'STRICT' | 'AUDIT' | 'NONE',
      branch.punch_verification_methods,
      empRow.punch_verification_methods_override,
    ),
    geofenceRadiusMeters: branch.geofence_radius_meters,
    scheduleName: schedRow.name,
    schedule,
  };

  const now = new Date();
  const todayDate = getLocalDateString(now, branch.timezone);
  const sinceIso = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();

  const [{ data: punchRows }, { data: approvedAdjRows }, adjustments] = await Promise.all([
    supabase
      .from('time_punches')
      .select('*')
      .eq('employee_id', empRow.id)
      .gte('punched_at', sinceIso)
      .order('punched_at', { ascending: true }),
    supabase
      .from('punch_adjustments')
      .select('*')
      .eq('employee_id', empRow.id)
      .in('shift_date', [previousDate(todayDate), todayDate])
      .eq('status', 'APPROVED'),
    listEmployeeAdjustments(empRow.id),
  ]);

  const rawPunches = punchRows ?? [];
  // A05-01: cada batida é exibida e apurada no fuso em que foi capturada.
  const zones = await loadPunchTimeZones(supabase, rawPunches.map((p) => p.id));
  const zoneOf = (id: string) => zones.get(id)?.zone ?? branch.timezone;
  const approvedAdjustments: ApprovedAdjustment[] = (approvedAdjRows ?? [])
    .map(toApprovedDomainAdjustment)
    .filter((a): a is ApprovedAdjustment => a !== null);

  const receipts: PunchReceiptDTO[] = rawPunches.map((p) => ({
    id: p.id,
    organization_id: p.organization_id,
    company_id: p.company_id,
    company_legal_name: company.legal_name,
    company_cnpj: company.cnpj.trim(),
    branch_id: p.branch_id,
    branch_name: branch.name,
    branch_timezone: zoneOf(p.id),
    employee_id: p.employee_id,
    employee_full_name: empRow.full_name,
    employee_cpf: empRow.cpf.trim(),
    nsr: p.nsr,
    punched_at: p.punched_at,
    punch_type: p.punch_type as PunchType | null,
    source: p.source as 'WEB' | 'MOBILE' | 'TOTEM',
    geofence_mode_applied: p.geofence_mode_applied as 'STRICT' | 'AUDIT' | 'NONE',
    geofence_status: p.geofence_status as GeofenceStatus,
    distance_meters: p.distance_meters,
    integrity_hash: p.integrity_hash.trim(),
    location_verification: (p.location_verification as LocationVerification | null) ?? null,
  }));

  const cltEvents: PunchEvent[] = rawPunches.map((p) => ({
    id: p.id,
    punchedAtUtc: p.punched_at,
    punchType: p.punch_type as PunchType | null,
    geofenceStatus: p.geofence_status as GeofenceStatus,
    locationVerification: (p.location_verification as LocationVerification | null) ?? null,
    timeZone: zoneOf(p.id),
  }));

  // Turno noturno: depois da meia-noite, a jornada atual ainda é a que começou ontem.
  const currentShift = resolveCurrentShift({
    punches: cltEvents,
    now,
    todayDate,
    timeZone: branch.timezone,
    entryTime: schedule.entryTime,
    exitTime: schedule.exitTime,
  });

  const todayCalculation = calculateDay({
    shiftDate: currentShift.shiftDate,
    timeZone: branch.timezone,
    schedule,
    punches: currentShift.punches,
    adjustments: approvedAdjustments,
  });

  const todayPunches = receipts.filter((r) => currentShift.punchIds.has(r.id));

  return {
    profile,
    todayDate,
    shiftDate: currentShift.shiftDate,
    todayPunches: todayPunches.reverse(),
    todayCalculation,
    adjustments,
  };
}

export async function getPanelDashboard(organizationId: string, selectedDate?: string): Promise<{
  targetDate: string;
  summaries: PanelEmployeeDailySummaryDTO[];
  recentPunches: PunchReceiptDTO[];
  rejectedAttempts: RejectedAttemptDTO[];
}> {
  const supabase = await createSupabaseServerClient();
  const targetDate = selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
    ? selectedDate
    : getLocalDateString(new Date(), 'America/Sao_Paulo');

  const { data: employees } = await supabase
    .from('employees')
    .select(
      `
      id,
      full_name,
      cpf,
      companies!inner (
        id,
        legal_name,
        cnpj
      ),
      branches!inner (
        id,
        name,
        timezone
      ),
      work_schedules!inner (
        name,
        schedule_type,
        daily_expected_minutes,
        break_minutes,
        entry_time,
        exit_time,
        tolerance_per_punch_minutes,
        tolerance_daily_minutes,
        config
      )
    `,
    )
    .eq('organization_id', organizationId)
    .eq('active', true)
    .order('full_name', { ascending: true });

  const startWindow = new Date(`${targetDate}T00:00:00Z`);
  startWindow.setUTCDate(startWindow.getUTCDate() - 1);
  const endWindow = new Date(`${targetDate}T23:59:59Z`);
  endWindow.setUTCDate(endWindow.getUTCDate() + 2);

  const [{ data: punches }, { data: approvedAdjRows }] = await Promise.all([
    supabase
      .from('time_punches')
      .select('*')
      .eq('organization_id', organizationId)
      .gte('punched_at', startWindow.toISOString())
      .lte('punched_at', endWindow.toISOString())
      .order('punched_at', { ascending: true }),
    supabase
      .from('punch_adjustments')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('shift_date', targetDate)
      .eq('status', 'APPROVED'),
  ]);

  const adjustmentsByEmp = new Map<string, ApprovedAdjustment[]>();
  for (const row of approvedAdjRows ?? []) {
    const mapped = toApprovedDomainAdjustment(row);
    if (!mapped) continue;
    const list = adjustmentsByEmp.get(row.employee_id) ?? [];
    list.push(mapped);
    adjustmentsByEmp.set(row.employee_id, list);
  }

  const windowZones = await loadPunchTimeZones(supabase, (punches ?? []).map((p) => p.id));
  const punchesByEmp = new Map<string, PunchEvent[]>();
  for (const p of punches ?? []) {
    const list = punchesByEmp.get(p.employee_id) ?? [];
    list.push({
      id: p.id,
      punchedAtUtc: p.punched_at,
      punchType: p.punch_type as PunchType | null,
      geofenceStatus: p.geofence_status as GeofenceStatus,
      locationVerification: (p.location_verification as LocationVerification | null) ?? null,
      timeZone: windowZones.get(p.id)?.zone,
    });
    punchesByEmp.set(p.employee_id, list);
  }

  const empMap = new Map<
    string,
    {
      fullName: string;
      cpf: string;
      companyLegalName: string;
      companyCnpj: string;
      branchName: string;
      branchTimezone: string;
    }
  >();

  const summaries: PanelEmployeeDailySummaryDTO[] = (employees ?? []).map((emp) => {
    const company = Array.isArray(emp.companies) ? emp.companies[0]! : emp.companies;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    const schedRow = Array.isArray(emp.work_schedules)
      ? emp.work_schedules[0]!
      : emp.work_schedules;

    empMap.set(emp.id, {
      fullName: emp.full_name,
      cpf: emp.cpf.trim(),
      companyLegalName: company.legal_name,
      companyCnpj: company.cnpj.trim(),
      branchName: branch.name,
      branchTimezone: branch.timezone,
    });

    const calculation = calculateDay({
      shiftDate: targetDate,
      timeZone: branch.timezone,
      schedule: parseSchedule(schedRow),
      punches: punchesByEmp.get(emp.id) ?? [],
      adjustments: adjustmentsByEmp.get(emp.id) ?? [],
    });

    return {
      employeeId: emp.id,
      fullName: emp.full_name,
      cpf: emp.cpf.trim(),
      branchName: branch.name,
      branchTimezone: branch.timezone,
      scheduleName: schedRow.name,
      calculation,
    };
  });

  const { data: recentRows } = await supabase
    .from('time_punches')
    .select('*')
    .eq('organization_id', organizationId)
    .order('punched_at', { ascending: false })
    .limit(30);

  const recentZones = await loadPunchTimeZones(supabase, (recentRows ?? []).map((p) => p.id));
  const recentPunches: PunchReceiptDTO[] = (recentRows ?? []).map((p) => {
    const meta = empMap.get(p.employee_id);
    return {
      id: p.id,
      organization_id: p.organization_id,
      company_id: p.company_id,
      company_legal_name: meta?.companyLegalName ?? '',
      company_cnpj: meta?.companyCnpj ?? '',
      branch_id: p.branch_id,
      branch_name: meta?.branchName ?? '',
      branch_timezone: recentZones.get(p.id)?.zone ?? meta?.branchTimezone ?? 'America/Sao_Paulo',
      employee_id: p.employee_id,
      employee_full_name: meta?.fullName ?? p.employee_id,
      employee_cpf: meta?.cpf ?? '',
      nsr: p.nsr,
      punched_at: p.punched_at,
      punch_type: p.punch_type as PunchType | null,
      source: p.source as 'WEB' | 'MOBILE' | 'TOTEM',
      geofence_mode_applied: p.geofence_mode_applied as 'STRICT' | 'AUDIT' | 'NONE',
      geofence_status: p.geofence_status as GeofenceStatus,
      distance_meters: p.distance_meters,
      integrity_hash: p.integrity_hash.trim(),
    };
  });

  const { data: rejectedRows } = await supabase
    .from('punch_rejected_attempts')
    .select(
      `
      id,
      attempted_at,
      reason,
      distance_meters,
      effective_distance_meters,
      accuracy_meters,
      geofence_radius_meters,
      employees!inner ( full_name ),
      branches!inner ( name )
    `,
    )
    .eq('organization_id', organizationId)
    .order('attempted_at', { ascending: false })
    .limit(30);

  const rejectedAttempts: RejectedAttemptDTO[] = (rejectedRows ?? []).map((r) => {
    const emp = Array.isArray(r.employees) ? r.employees[0]! : r.employees;
    const branch = Array.isArray(r.branches) ? r.branches[0]! : r.branches;
    return {
      id: r.id,
      attemptedAt: r.attempted_at,
      employeeName: emp.full_name,
      branchName: branch.name,
      reason: r.reason as 'LOCATION_REQUIRED' | 'OUT_OF_GEOFENCE',
      distanceMeters: r.distance_meters,
      effectiveDistanceMeters: r.effective_distance_meters,
      accuracyMeters: r.accuracy_meters,
      geofenceRadiusMeters: r.geofence_radius_meters,
    };
  });

  return {
    targetDate,
    summaries,
    recentPunches,
    rejectedAttempts,
  };
}
