import 'server-only';
import { periodEnded } from '@/domain/timesheet/period';
import { IncompleteReadError, readAll } from './complete-read';
import {
  calculateDay,
  calculateMonth,
  evaluateTimeBankMonth,
  reconstructOpenCreditLots,
  type ApprovedAdjustment,
  type EvaluateTimeBankResult,
  type MonthlyCalculationResult,
  type OpenCreditLot,
  type PunchEvent,
  type TimeBankEntryType,
  type TimeBankLedgerEntry,
  type TimeBankPolicy,
  type WorkSchedule,
  type WorkScheduleConfig,
} from '@/domain/clt';
import type { GeofenceStatus, PunchType } from '@/domain/punch/integrity-hash';
import { monthlyOnCall } from '@/domain/timesheet/monthly-on-call';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { toApprovedDomainAdjustment } from './adjustments-repository';

export function getMonthPeriodBounds(referenceMonth: string): {
  periodStart: string;
  periodEnd: string;
} {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(referenceMonth);
  if (!match) {
    throw new Error(`Mes de referencia invalido: ${referenceMonth}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    periodStart: `${referenceMonth}-01`,
    periodEnd: `${referenceMonth}-${String(lastDay).padStart(2, '0')}`,
  };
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

export interface ComputedMonthClosurePayload {
  organizationId: string;
  companyId: string;
  employeeId: string;
  referenceMonth: string;
  periodStart: string;
  periodEnd: string;
  periodEnded: boolean;
  pendingAdjustmentsCount: number;
  monthly: MonthlyCalculationResult;
  timeBank: EvaluateTimeBankResult;
  snapshotJson: Record<string, unknown>;
  totalsJson: Record<string, unknown>;
}

export async function buildEmployeeMonthClosure(
  organizationId: string,
  employeeId: string,
  referenceMonth: string,
): Promise<ComputedMonthClosurePayload | null> {
  const supabase = await createSupabaseServerClient();
  const { periodStart, periodEnd } = getMonthPeriodBounds(referenceMonth);

  const { data: revision, error: revisionError } = await supabase.rpc('closure_revision', { p_employee_id: employeeId });
  if (revisionError) throw new IncompleteReadError();
  if (!revision) return null;

  const { data: emp, error: employeeError } = await supabase
    .from('employees')
    .select(
      `
      id,
      organization_id,
      company_id,
      branch_id,
      full_name,
      cpf,
      companies!inner ( id, legal_name, cnpj, time_bank_policy ),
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
    .eq('id', employeeId)
    .eq('organization_id', organizationId)
    .maybeSingle();

  if (employeeError) throw new IncompleteReadError(employeeError.code);
  if (!emp) return null;

  const company = Array.isArray(emp.companies) ? emp.companies[0]! : emp.companies;
  const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
  const sched = Array.isArray(emp.work_schedules)
    ? emp.work_schedules[0]!
    : emp.work_schedules;

  const startWindow = new Date(`${periodStart}T00:00:00Z`);
  startWindow.setUTCDate(startWindow.getUTCDate() - 1);
  const previousDay = startWindow.toISOString().slice(0, 10);
  startWindow.setUTCDate(startWindow.getUTCDate() - 1);
  const endWindow = new Date(`${periodEnd}T23:59:59Z`);
  endWindow.setUTCDate(endWindow.getUTCDate() + 1);
  const nextDay = endWindow.toISOString().slice(0, 10);
  endWindow.setUTCDate(endWindow.getUTCDate() + 2);

  const [punchesRes, adjRes, holidaysRes, bankRes, vacRes, shifts] = await Promise.all([
    readAll((from, to) => supabase
      .from('time_punches')
      .select('*', { count: 'exact' })
      .eq('employee_id', employeeId)
      .gte('punched_at', startWindow.toISOString())
      .lte('punched_at', endWindow.toISOString())
      .order('punched_at', { ascending: true })
      .order('id').range(from, to)),
    readAll((from, to) => supabase
      .from('punch_adjustments')
      .select('*', { count: 'exact' })
      .eq('employee_id', employeeId)
      .gte('shift_date', previousDay)
      .lte('shift_date', nextDay)
      .in('status', ['PENDING', 'APPROVED'])
      .order('id').range(from, to)),
    readAll((from, to) => supabase
      .from('holidays')
      .select('id, holiday_date, branch_id', { count: 'exact' })
      .eq('organization_id', organizationId)
      .gte('holiday_date', periodStart)
      .lte('holiday_date', periodEnd)
      .order('id').range(from, to)),
    readAll((from, to) => supabase
      .from('time_bank_entries')
      .select('*', { count: 'exact' })
      .eq('employee_id', employeeId)
      .lt('reference_month', referenceMonth)
      .order('created_at', { ascending: true })
      .order('id').range(from, to)),
    readAll((from, to) => supabase
      .from('vacation_requests')
      .select('id, start_date, end_date', { count: 'exact' })
      .eq('employee_id', employeeId)
      .eq('status', 'APPROVED')
      .lte('start_date', periodEnd)
      .gte('end_date', periodStart)
      .order('id').range(from, to)),
    readAll((from, to) => supabase
      .from('on_call_shifts')
      .select('id, starts_at, ends_at', { count: 'exact' })
      .eq('employee_id', employeeId)
      .eq('status', 'SCHEDULED')
      .lt('starts_at', endWindow.toISOString())
      .gt('ends_at', startWindow.toISOString())
      .order('id').range(from, to)),
  ]);

  const vacationDates: string[] = [];
  for (const vr of vacRes) {
    const start = new Date(`${vr.start_date}T00:00:00Z`);
    const end = new Date(`${vr.end_date}T00:00:00Z`);
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      if (iso >= periodStart && iso <= periodEnd) {
        vacationDates.push(iso);
      }
    }
  }

  const punches: PunchEvent[] = punchesRes.map((p) => ({
    id: p.id,
    punchedAtUtc: p.punched_at,
    punchType: p.punch_type as PunchType | null,
    geofenceStatus: p.geofence_status as GeofenceStatus,
  }));

  const pendingAdjustmentsCount = adjRes.filter(a =>
    a.status === 'PENDING' && a.shift_date >= periodStart && a.shift_date <= periodEnd).length;
  const approvedAdjustments: ApprovedAdjustment[] = adjRes
    .filter((a) => a.status === 'APPROVED')
    .map(row => {
      const adjustment = toApprovedDomainAdjustment(row);
      if (!adjustment) throw new IncompleteReadError();
      return adjustment;
    });

  const holidays = holidaysRes
    .filter((h) => h.branch_id === null || h.branch_id === branch.id)
    .map((h) => h.holiday_date);

  const historicalEntries: TimeBankLedgerEntry[] = bankRes.map((e) => ({
    id: e.id,
    entryType: e.entry_type as TimeBankEntryType,
    minutes: e.minutes,
    referenceMonth: e.reference_month,
    expiresAt: e.expires_at,
    createdAt: e.created_at,
    note: e.note,
  }));

  const schedule = parseSchedule(sched);
  const adjacentDay = (shiftDate: string, events: PunchEvent[]) => calculateDay({
    shiftDate, schedule, timeZone: branch.timezone, punches: events, adjustments: approvedAdjustments,
  });
  const previous = adjacentDay(previousDay, punches);
  const used = new Set(previous.pairs.flatMap(pair => [pair.entryPunchId, pair.exitPunchId]));
  const monthly = calculateMonth({
    referenceMonth,
    periodStart,
    periodEnd,
    timeZone: branch.timezone,
    schedule,
    holidays,
    vacationDates,
    punches: punches.filter(p => !used.has(p.id)),
    adjustments: approvedAdjustments,
  });

  const policy = company.time_bank_policy as TimeBankPolicy;
  const timeBank = evaluateTimeBankMonth({
    policy,
    referenceMonth,
    periodEnd,
    overtime50Minutes: monthly.totals.overtime50Minutes,
    overtime100Minutes: monthly.totals.overtime100Minutes,
    deficitMinutes: monthly.totals.deficitMinutes,
    historicalEntries,
  });

  const bankEntriesJson = timeBank.newLedgerEntries.map((entry) => ({
    entry_type: entry.entryType,
    minutes: entry.minutes,
    expires_at: entry.expiresAt,
    note: entry.note,
  }));

  for (const pair of monthly.days.at(-1)?.pairs ?? []) {
    used.add(pair.entryPunchId);
    used.add(pair.exitPunchId);
  }
  const next = adjacentDay(nextDay, punches.filter(p => !used.has(p.id)));
  const onCall = monthlyOnCall(branch.timezone, periodStart, periodEnd,
    shifts.map(s => ({ id: s.id, startsAtUtc: s.starts_at, endsAtUtc: s.ends_at })),
    [previous, ...monthly.days, next], punches, approvedAdjustments);
  const snapshotJson = {
    revision,
    bankEntries: bankEntriesJson,
    onCall,
    companyLegalName: company.legal_name,
    companyCnpj: company.cnpj.trim(),
    branchName: branch.name,
    branchTimezone: branch.timezone,
    employeeFullName: emp.full_name,
    employeeCpf: emp.cpf.trim(),
    scheduleName: sched.name,
    schedule,
    holidays,
    days: monthly.days,
  };

  const totalsJson = {
    ...monthly.totals,
    standbyMinutes: onCall.standbyMinutes,
    standbyEquivalentPayMinutes: onCall.standbyEquivalentPayMinutes,
    activatedWorkedMinutes: onCall.activatedWorkedMinutes,
    interjornadaDeficitMinutes: onCall.interjornadaDeficitMinutes,
    timeBankPolicy: policy,
    openingBankBalanceMinutes: timeBank.openingBalanceMinutes,
    closingBankBalanceMinutes: timeBank.closingBalanceMinutes,
    payrollOvertime50Minutes: timeBank.payrollOvertime50Minutes,
    payrollOvertime100Minutes: timeBank.payrollOvertime100Minutes,
    payrollDeficitMinutes: timeBank.payrollDeficitMinutes,
    expiredPayoutMinutes: timeBank.expiredPayoutMinutes,
  };

  return {
    organizationId,
    companyId: company.id,
    employeeId: emp.id,
    referenceMonth,
    periodStart,
    periodEnd,
    periodEnded: periodEnded(periodEnd, branch.timezone),
    pendingAdjustmentsCount,
    monthly,
    timeBank,
    snapshotJson,
    totalsJson,
  };
}

export interface ClosingEmployeeRowDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  companyName: string;
  branchName: string;
  timeBankPolicy: TimeBankPolicy;
  timesheetStatus: 'OPEN' | 'CLOSED' | 'SIGNED';
  timesheetId: string | null;
  periodEnded: boolean;
  pendingAdjustmentsCount: number;
  incompleteDaysCount: number;
  workedClockMinutes: number;
  overtime50Minutes: number;
  overtime100Minutes: number;
  deficitMinutes: number;
  closingBankBalanceMinutes: number;
  payrollOvertime50Minutes: number;
  payrollOvertime100Minutes: number;
  signedAt: string | null;
}

export async function getClosingDashboard(organizationId: string, referenceMonth: string) {
  const supabase = await createSupabaseServerClient();

  const [employeesRes, timesheetsRes, holidaysRes, companiesRes, branchesRes] = await Promise.all([
    supabase
      .from('employees')
      .select('id, full_name, cpf, companies!inner(id, trade_name, time_bank_policy), branches!inner(name)')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('full_name', { ascending: true }),
    supabase
      .from('monthly_timesheets')
      .select('id, employee_id, status, totals_json, signed_at')
      .eq('organization_id', organizationId)
      .eq('reference_month', referenceMonth),
    supabase
      .from('holidays')
      .select('id, holiday_date, name, branch_id')
      .eq('organization_id', organizationId)
      .order('holiday_date', { ascending: true }),
    supabase
      .from('companies')
      .select('id, trade_name, cnpj, time_bank_policy')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('trade_name', { ascending: true }),
    supabase
      .from('branches')
      .select('id, name')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('name', { ascending: true }),
  ]);

  const tsByEmp = new Map((timesheetsRes.data ?? []).map((t) => [t.employee_id, t]));

  const rows: ClosingEmployeeRowDTO[] = [];
  for (const emp of employeesRes.data ?? []) {
    const comp = Array.isArray(emp.companies) ? emp.companies[0]! : emp.companies;
    const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
    const existing = tsByEmp.get(emp.id);

    if (existing) {
      const totals = (existing.totals_json ?? {}) as Record<string, number>;
      rows.push({
        employeeId: emp.id,
        fullName: emp.full_name,
        cpf: emp.cpf.trim(),
        companyName: comp.trade_name,
        branchName: branch.name,
        timeBankPolicy: comp.time_bank_policy as TimeBankPolicy,
        timesheetStatus: existing.status as 'CLOSED' | 'SIGNED',
        timesheetId: existing.id,
        periodEnded: true,
        pendingAdjustmentsCount: 0,
        incompleteDaysCount: totals.incompleteDaysCount ?? 0,
        workedClockMinutes: totals.workedClockMinutes ?? 0,
        overtime50Minutes: totals.overtime50Minutes ?? 0,
        overtime100Minutes: totals.overtime100Minutes ?? 0,
        deficitMinutes: totals.deficitMinutes ?? 0,
        closingBankBalanceMinutes: totals.closingBankBalanceMinutes ?? 0,
        payrollOvertime50Minutes: totals.payrollOvertime50Minutes ?? 0,
        payrollOvertime100Minutes: totals.payrollOvertime100Minutes ?? 0,
        signedAt: existing.signed_at,
      });
    } else {
      const preview = await buildEmployeeMonthClosure(organizationId, emp.id, referenceMonth);
      if (!preview) continue;
      rows.push({
        employeeId: emp.id,
        fullName: emp.full_name,
        cpf: emp.cpf.trim(),
        companyName: comp.trade_name,
        branchName: branch.name,
        timeBankPolicy: comp.time_bank_policy as TimeBankPolicy,
        timesheetStatus: 'OPEN',
        timesheetId: null,
        periodEnded: preview.periodEnded,
        pendingAdjustmentsCount: preview.pendingAdjustmentsCount,
        incompleteDaysCount: preview.monthly.totals.incompleteDaysCount,
        workedClockMinutes: preview.monthly.totals.workedClockMinutes,
        overtime50Minutes: preview.monthly.totals.overtime50Minutes,
        overtime100Minutes: preview.monthly.totals.overtime100Minutes,
        deficitMinutes: preview.monthly.totals.deficitMinutes,
        closingBankBalanceMinutes: preview.timeBank.closingBalanceMinutes,
        payrollOvertime50Minutes: preview.timeBank.payrollOvertime50Minutes,
        payrollOvertime100Minutes: preview.timeBank.payrollOvertime100Minutes,
        signedAt: null,
      });
    }
  }

  return {
    referenceMonth,
    rows,
    holidays: (holidaysRes.data ?? []).map((h) => ({
      id: h.id,
      holidayDate: h.holiday_date,
      name: h.name,
      branchId: h.branch_id,
    })),
    companies: (companiesRes.data ?? []).map((c) => ({
      id: c.id,
      tradeName: c.trade_name,
      cnpj: c.cnpj.trim(),
      timeBankPolicy: c.time_bank_policy as TimeBankPolicy,
    })),
    branches: (branchesRes.data ?? []).map((b) => ({
      id: b.id,
      name: b.name,
    })),
  };
}

export interface SelfTimesheetDTO {
  id: string;
  referenceMonth: string;
  periodStart: string;
  periodEnd: string;
  status: 'CLOSED' | 'SIGNED';
  timeBankPolicyApplied: TimeBankPolicy;
  timesheetHash: string;
  closedAt: string;
  signedAt: string | null;
  signatureHash: string | null;
  totals: Record<string, number | string>;
  snapshot: {
    companyLegalName?: string;
    companyCnpj?: string;
    branchName?: string;
    branchTimezone?: string;
    employeeFullName?: string;
    employeeCpf?: string;
    scheduleName?: string;
    days?: Array<{
      shiftDate: string;
      status: string;
      workedClockMinutes: number;
      expectedMinutes: number;
      nightClockMinutes: number;
      nightReductionMinutes: number;
      overtimeMinutes: number;
      deficitMinutes: number;
      excusedMinutes?: number;
      flags: string[];
    }>;
  };
}

export async function getSelfTimesheetsDashboard(
  organizationId: string,
  userId: string,
): Promise<{
  employeeFound: boolean;
  bankBalanceMinutes: number;
  openLots: OpenCreditLot[];
  timesheets: SelfTimesheetDTO[];
}> {
  const supabase = await createSupabaseServerClient();

  const { data: emp } = await supabase
    .from('employees')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();

  if (!emp) {
    return {
      employeeFound: false,
      bankBalanceMinutes: 0,
      openLots: [],
      timesheets: [],
    };
  }

  const [tsRes, bankRes] = await Promise.all([
    supabase
      .from('monthly_timesheets')
      .select('*')
      .eq('employee_id', emp.id)
      .order('reference_month', { ascending: false })
      .limit(24),
    supabase
      .from('time_bank_entries')
      .select('*')
      .eq('employee_id', emp.id)
      .order('created_at', { ascending: true }),
  ]);

  const entries: TimeBankLedgerEntry[] = (bankRes.data ?? []).map((e) => ({
    id: e.id,
    entryType: e.entry_type as TimeBankEntryType,
    minutes: e.minutes,
    referenceMonth: e.reference_month,
    expiresAt: e.expires_at,
    createdAt: e.created_at,
    note: e.note,
  }));

  const bankBalanceMinutes = entries.reduce((acc, e) => acc + e.minutes, 0);
  const openLots = reconstructOpenCreditLots(entries);

  const timesheets: SelfTimesheetDTO[] = (tsRes.data ?? []).map((t) => ({
    id: t.id,
    referenceMonth: t.reference_month,
    periodStart: t.period_start,
    periodEnd: t.period_end,
    status: t.status as 'CLOSED' | 'SIGNED',
    timeBankPolicyApplied: t.time_bank_policy_applied as TimeBankPolicy,
    timesheetHash: t.timesheet_hash.trim(),
    closedAt: t.closed_at,
    signedAt: t.signed_at,
    signatureHash: t.signature_hash ? t.signature_hash.trim() : null,
    totals: (t.totals_json ?? {}) as Record<string, number | string>,
    snapshot: (t.snapshot_json ?? {}) as SelfTimesheetDTO['snapshot'],
  }));

  return {
    employeeFound: true,
    bankBalanceMinutes,
    openLots,
    timesheets,
  };
}
