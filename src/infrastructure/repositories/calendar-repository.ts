import 'server-only';
import {
  calculateDay,
  type ApprovedAdjustment,
  type PunchEvent,
  type WorkSchedule,
  type WorkScheduleConfig,
} from '@/domain/clt';
import type { LocationVerification } from '@/domain/clt';
import {
  getWeekBounds,
  shiftWeekStart,
  summarizeCalendarColumns,
  type CalendarColumnSummary,
} from '@/domain/calendar/team-calendar';
import type { GeofenceStatus, PunchType } from '@/domain/punch/integrity-hash';
import { toApprovedDomainAdjustment } from '@/infrastructure/repositories/adjustments-repository';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface CalendarDrilldownPunchDTO {
  id: string;
  nsr: number;
  punchedAtUtc: string;
  source: string;
  verificationMethod: string;
  geofenceStatus: string;
  distanceMeters: number | null;
}

export interface CalendarDrilldownAdjustmentDTO {
  id: string;
  adjustmentType: string;
  status: string;
  reason: string;
}

export interface CalendarDayCellDTO {
  date: string;
  status: string;
  expectedMinutes: number;
  workedClockMinutes: number;
  nightClockMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  breakTakenMinutes: number;
  flags: string[];
  isHoliday: boolean;
  hasOnCall: boolean;
  punches: CalendarDrilldownPunchDTO[];
  adjustments: CalendarDrilldownAdjustmentDTO[];
}

export interface CalendarEmployeeRowDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  scheduleName: string;
  totalWorkedMinutes: number;
  totalExpectedMinutes: number;
  cells: CalendarDayCellDTO[];
}

export interface TeamCalendarWeekDTO {
  weekStart: string;
  weekEnd: string;
  prevWeekStart: string;
  nextWeekStart: string;
  todayYmd: string;
  days: string[];
  columnTotals: CalendarColumnSummary[];
  branches: Array<{ id: string; name: string }>;
  rows: CalendarEmployeeRowDTO[];
}

function getLocalDateYmd(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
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

export async function getTeamCalendarWeek(
  organizationId: string,
  anchorYmd?: string,
): Promise<TeamCalendarWeekDTO> {
  const supabase = await createSupabaseServerClient();
  const todayYmd = getLocalDateYmd(new Date(), 'America/Sao_Paulo');
  const validAnchor = anchorYmd && /^\d{4}-\d{2}-\d{2}$/.test(anchorYmd) ? anchorYmd : todayYmd;
  const bounds = getWeekBounds(validAnchor);

  const windowStart = new Date(`${bounds.weekStart}T00:00:00Z`);
  windowStart.setUTCDate(windowStart.getUTCDate() - 1);
  const windowEnd = new Date(`${bounds.weekEnd}T23:59:59Z`);
  windowEnd.setUTCDate(windowEnd.getUTCDate() + 2);

  const [employeesRes, punchesRes, adjustmentsRes, vacationsRes, holidaysRes, onCallRes, branchesRes] =
    await Promise.all([
      supabase
        .from('employees')
        .select(
          `
          id,
          full_name,
          cpf,
          branch_id,
          branches!inner ( id, name, timezone ),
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
        .order('full_name', { ascending: true }),
      supabase
        .from('time_punches')
        .select(
          'id, employee_id, nsr, punched_at, punch_type, source, verification_method, geofence_status, location_verification, distance_meters',
        )
        .eq('organization_id', organizationId)
        .gte('punched_at', windowStart.toISOString())
        .lte('punched_at', windowEnd.toISOString())
        .order('punched_at', { ascending: true }),
      supabase
        .from('punch_adjustments')
        .select('*')
        .eq('organization_id', organizationId)
        .gte('shift_date', bounds.weekStart)
        .lte('shift_date', bounds.weekEnd)
        .in('status', ['PENDING', 'APPROVED']),
      supabase
        .from('vacation_requests')
        .select('employee_id, start_date, end_date')
        .eq('organization_id', organizationId)
        .eq('status', 'APPROVED')
        .lte('start_date', bounds.weekEnd)
        .gte('end_date', bounds.weekStart),
      supabase
        .from('holidays')
        .select('holiday_date, branch_id')
        .eq('organization_id', organizationId)
        .gte('holiday_date', bounds.weekStart)
        .lte('holiday_date', bounds.weekEnd),
      supabase
        .from('on_call_shifts')
        .select('employee_id, starts_at, ends_at')
        .eq('organization_id', organizationId)
        .lte('starts_at', windowEnd.toISOString())
        .gte('ends_at', windowStart.toISOString()),
      supabase
        .from('branches')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('active', true)
        .order('name', { ascending: true }),
    ]);

  const punchesByEmp = new Map<
    string,
    Array<{
      id: string;
      nsr: number;
      punched_at: string;
      punch_type: string | null;
      source: string;
      verification_method: string;
      geofence_status: string;
      location_verification: string | null;
      distance_meters: number | null;
    }>
  >();
  for (const p of punchesRes.data ?? []) {
    const list = punchesByEmp.get(p.employee_id);
    if (list) list.push(p);
    else punchesByEmp.set(p.employee_id, [p]);
  }

  const adjByEmp = new Map<string, typeof adjustmentsRes.data>();
  for (const a of adjustmentsRes.data ?? []) {
    const list = adjByEmp.get(a.employee_id);
    if (list) list.push(a);
    else adjByEmp.set(a.employee_id, [a]);
  }

  const vacByEmp = new Map<string, Array<{ start: string; end: string }>>();
  for (const v of vacationsRes.data ?? []) {
    const list = vacByEmp.get(v.employee_id);
    const entry = { start: v.start_date, end: v.end_date };
    if (list) list.push(entry);
    else vacByEmp.set(v.employee_id, [entry]);
  }

  const onCallByEmp = new Map<string, Array<{ startsAt: string; endsAt: string }>>();
  for (const oc of onCallRes.data ?? []) {
    const list = onCallByEmp.get(oc.employee_id);
    const entry = { startsAt: oc.starts_at, endsAt: oc.ends_at };
    if (list) list.push(entry);
    else onCallByEmp.set(oc.employee_id, [entry]);
  }

  const holidayRows = holidaysRes.data ?? [];
  const rows: CalendarEmployeeRowDTO[] = [];

  for (const emp of employeesRes.data ?? []) {
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    const schedRow = Array.isArray(emp.work_schedules)
      ? emp.work_schedules[0]!
      : emp.work_schedules;
    const schedule = parseSchedule(schedRow);
    const empPunches = punchesByEmp.get(emp.id) ?? [];
    const empAdjs = adjByEmp.get(emp.id) ?? [];
    const empVacs = vacByEmp.get(emp.id) ?? [];
    const empOnCalls = onCallByEmp.get(emp.id) ?? [];

    const domainPunches: PunchEvent[] = empPunches.map((p) => ({
      id: p.id,
      punchedAtUtc: p.punched_at,
      punchType: (p.punch_type as PunchType | null) ?? null,
      geofenceStatus: p.geofence_status as GeofenceStatus,
      locationVerification: (p.location_verification as LocationVerification | null) ?? null,
    }));

    const approvedAdjustments: ApprovedAdjustment[] = empAdjs
      .filter((a) => a.status === 'APPROVED')
      .map((a) => toApprovedDomainAdjustment(a))
      .filter((a): a is ApprovedAdjustment => a !== null);

    let totalWorkedMinutes = 0;
    let totalExpectedMinutes = 0;
    const cells: CalendarDayCellDTO[] = [];

    for (const date of bounds.days) {
      const isHoliday = holidayRows.some(
        (h) => h.holiday_date === date && (h.branch_id === null || h.branch_id === branch.id),
      );
      const isVacation = empVacs.some((v) => date >= v.start && date <= v.end);
      const hasOnCall = empOnCalls.some((oc) => {
        const sDay = getLocalDateYmd(new Date(oc.startsAt), branch.timezone);
        const eDay = getLocalDateYmd(new Date(oc.endsAt), branch.timezone);
        return date >= sDay && date <= eDay;
      });

      const calc = calculateDay({
        shiftDate: date,
        timeZone: branch.timezone,
        schedule,
        punches: domainPunches,
        adjustments: approvedAdjustments.filter((a) => a.shiftDate === date),
        isHoliday,
        isVacation,
      });

      totalWorkedMinutes += calc.workedClockMinutes;
      totalExpectedMinutes += calc.expectedMinutes;

      const dayPunches: CalendarDrilldownPunchDTO[] = empPunches
        .filter((p) => getLocalDateYmd(new Date(p.punched_at), branch.timezone) === date)
        .map((p) => ({
          id: p.id,
          nsr: Number(p.nsr),
          punchedAtUtc: p.punched_at,
          source: p.source,
          verificationMethod: p.verification_method,
          geofenceStatus: p.geofence_status,
          distanceMeters: p.distance_meters,
        }));

      const dayAdjs: CalendarDrilldownAdjustmentDTO[] = empAdjs
        .filter((a) => a.shift_date === date)
        .map((a) => ({
          id: a.id,
          adjustmentType: a.adjustment_type,
          status: a.status,
          reason: a.reason,
        }));

      cells.push({
        date,
        status: calc.status,
        expectedMinutes: calc.expectedMinutes,
        workedClockMinutes: calc.workedClockMinutes,
        nightClockMinutes: calc.nightClockMinutes,
        overtimeMinutes: calc.overtimeMinutes,
        deficitMinutes: calc.deficitMinutes,
        breakTakenMinutes: calc.breakTakenMinutes,
        flags: calc.flags,
        isHoliday,
        hasOnCall,
        punches: dayPunches,
        adjustments: dayAdjs,
      });
    }

    rows.push({
      employeeId: emp.id,
      fullName: emp.full_name,
      cpf: emp.cpf.trim(),
      branchId: branch.id,
      branchName: branch.name,
      branchTimezone: branch.timezone,
      scheduleName: schedRow.name,
      totalWorkedMinutes,
      totalExpectedMinutes,
      cells,
    });
  }

  return {
    weekStart: bounds.weekStart,
    weekEnd: bounds.weekEnd,
    prevWeekStart: shiftWeekStart(bounds.weekStart, -1),
    nextWeekStart: shiftWeekStart(bounds.weekStart, 1),
    todayYmd,
    days: bounds.days,
    columnTotals: summarizeCalendarColumns(bounds.days, rows),
    branches: branchesRes.data ?? [],
    rows,
  };
}
