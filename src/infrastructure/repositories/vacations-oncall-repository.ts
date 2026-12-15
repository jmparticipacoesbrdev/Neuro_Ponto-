import 'server-only';
import {
  calculateOnCallStandby,
  computeVacationCycles,
  type CalculateOnCallResult,
  type VacationCycle,
  type WorkedInterval,
} from '@/domain/clt';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface VacationRequestDTO {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeUserId: string | null;
  acquisitionStart: string;
  acquisitionEnd: string;
  concessionLimit: string;
  entitledDays: number;
  startDate: string;
  endDate: string;
  daysCount: number;
  abonoPecuniarioDays: number;
  abonoRequiresEmployerConsent: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
}

export interface OnCallShiftDTO {
  id: string;
  employeeId: string;
  employeeName: string;
  branchTimezone: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
}

function pairPunchesToWorkedIntervals(punchesUtc: string[]): WorkedInterval[] {
  const sorted = [...punchesUtc].sort(
    (a, b) => new Date(a).getTime() - new Date(b).getTime(),
  );
  const intervals: WorkedInterval[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 2) {
    const startUtc = sorted[i]!;
    const endUtc = sorted[i + 1]!;
    if (new Date(endUtc).getTime() - new Date(startUtc).getTime() <= 16 * 3600 * 1000) {
      intervals.push({ startUtc, endUtc });
    }
  }
  return intervals;
}

export async function getSelfVacationsAndOnCall(
  organizationId: string,
  userId: string,
): Promise<{
  employeeFound: boolean;
  employeeId: string | null;
  admissionDate: string | null;
  branchTimezone: string;
  cycles: VacationCycle[];
  vacations: VacationRequestDTO[];
  onCallShifts: OnCallShiftDTO[];
  onCallSummary: CalculateOnCallResult | null;
}> {
  const supabase = await createSupabaseServerClient();

  const { data: emp } = await supabase
    .from('employees')
    .select('id, full_name, admission_date, branches!inner(timezone)')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();

  if (!emp) {
    return {
      employeeFound: false,
      employeeId: null,
      admissionDate: null,
      branchTimezone: 'America/Sao_Paulo',
      cycles: [],
      vacations: [],
      onCallShifts: [],
      onCallSummary: null,
    };
  }

  const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
  const todayIso = new Date().toISOString().slice(0, 10);
  const cycles = computeVacationCycles(emp.admission_date, todayIso);

  const [vacRes, ocRes, punchesRes] = await Promise.all([
    supabase
      .from('vacation_requests')
      .select('*')
      .eq('employee_id', emp.id)
      .order('start_date', { ascending: false })
      .limit(30),
    supabase
      .from('on_call_shifts')
      .select('*')
      .eq('employee_id', emp.id)
      .order('starts_at', { ascending: false })
      .limit(30),
    supabase
      .from('time_punches')
      .select('punched_at')
      .eq('employee_id', emp.id)
      .gte('punched_at', new Date(Date.now() - 45 * 86_400_000).toISOString())
      .order('punched_at', { ascending: true }),
  ]);

  const scheduledShifts = (ocRes.data ?? []).filter((s) => s.status === 'SCHEDULED');
  const onCallSummary = calculateOnCallStandby({
    timeZone: branch.timezone,
    shifts: scheduledShifts.map((s) => ({
      id: s.id,
      startsAtUtc: s.starts_at,
      endsAtUtc: s.ends_at,
    })),
    workedIntervals: pairPunchesToWorkedIntervals(
      (punchesRes.data ?? []).map((p) => p.punched_at),
    ),
  });

  return {
    employeeFound: true,
    employeeId: emp.id,
    admissionDate: emp.admission_date,
    branchTimezone: branch.timezone,
    cycles,
    vacations: (vacRes.data ?? []).map((v) => ({
      id: v.id,
      employeeId: v.employee_id,
      employeeName: emp.full_name,
      employeeUserId: userId,
      acquisitionStart: v.acquisition_start,
      acquisitionEnd: v.acquisition_end,
      concessionLimit: v.concession_limit,
      entitledDays: v.entitled_days,
      startDate: v.start_date,
      endDate: v.end_date,
      daysCount: v.days_count,
      abonoPecuniarioDays: v.abono_pecuniario_days,
      abonoRequiresEmployerConsent: v.abono_requires_employer_consent,
      status: v.status as VacationRequestDTO['status'],
      reviewNote: v.review_note,
    })),
    onCallShifts: (ocRes.data ?? []).map((s) => ({
      id: s.id,
      employeeId: s.employee_id,
      employeeName: emp.full_name,
      branchTimezone: branch.timezone,
      startsAt: s.starts_at,
      endsAt: s.ends_at,
      note: s.note,
      status: s.status as 'SCHEDULED' | 'CANCELLED',
    })),
    onCallSummary,
  };
}

export async function getPanelVacationsAndOnCall(organizationId: string) {
  const supabase = await createSupabaseServerClient();

  const [vacRes, ocRes, empRes] = await Promise.all([
    supabase
      .from('vacation_requests')
      .select('*, employees!inner(full_name, user_id)')
      .eq('organization_id', organizationId)
      .order('requested_at', { ascending: false })
      .limit(80),
    supabase
      .from('on_call_shifts')
      .select('*, employees!inner(full_name, branches!inner(timezone))')
      .eq('organization_id', organizationId)
      .order('starts_at', { ascending: false })
      .limit(60),
    supabase
      .from('employees')
      .select('id, company_id, full_name, branches!inner(timezone)')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('full_name', { ascending: true }),
  ]);

  return {
    vacations: (vacRes.data ?? []).map((v) => {
      const emp = Array.isArray(v.employees) ? v.employees[0]! : v.employees;
      return {
        id: v.id,
        employeeId: v.employee_id,
        employeeName: emp.full_name,
        employeeUserId: emp.user_id,
        acquisitionStart: v.acquisition_start,
        acquisitionEnd: v.acquisition_end,
        concessionLimit: v.concession_limit,
        entitledDays: v.entitled_days,
        startDate: v.start_date,
        endDate: v.end_date,
        daysCount: v.days_count,
        abonoPecuniarioDays: v.abono_pecuniario_days,
        abonoRequiresEmployerConsent: v.abono_requires_employer_consent,
        status: v.status as VacationRequestDTO['status'],
        reviewNote: v.review_note,
      };
    }),
    onCallShifts: (ocRes.data ?? []).map((s) => {
      const emp = Array.isArray(s.employees) ? s.employees[0]! : s.employees;
      const br = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;
      return {
        id: s.id,
        employeeId: s.employee_id,
        employeeName: emp.full_name,
        branchTimezone: br.timezone,
        startsAt: s.starts_at,
        endsAt: s.ends_at,
        note: s.note,
        status: s.status as 'SCHEDULED' | 'CANCELLED',
      };
    }),
    employees: (empRes.data ?? []).map((e) => {
      const br = Array.isArray(e.branches) ? e.branches[0]! : e.branches;
      return {
        id: e.id,
        companyId: e.company_id,
        fullName: e.full_name,
        branchTimezone: br.timezone,
      };
    }),
  };
}
