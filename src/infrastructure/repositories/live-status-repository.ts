import 'server-only';
import {
  classifyEmployeeLiveStatus,
  summarizeLiveTeam,
  type LivePresenceState,
  type LiveTeamSummary,
} from '@/domain/live/live-status';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface LiveEmployeeItemDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  scheduleName: string;
  state: LivePresenceState;
  isLate: boolean;
  lateMinutes: number;
  punchCount: number;
  firstPunchUtc: string | null;
  lastPunchUtc: string | null;
  warning: 'PUNCH_DURING_VACATION' | null;
}

export interface PanelLiveStatusDTO {
  generatedAtUtc: string;
  summary: LiveTeamSummary;
  branches: Array<{ id: string; name: string }>;
  employees: LiveEmployeeItemDTO[];
}

function getLocalDateYmd(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function parseHhmmToMinutes(hhmm: string | null): number | null {
  if (!hhmm) return null;
  const parts = hhmm.split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function isExpectedDayForSchedule(
  localYmd: string,
  scheduleType: string,
  config: unknown,
  isHoliday: boolean,
): boolean {
  if (isHoliday && scheduleType !== '12x36') {
    return false;
  }
  const [y, m, d] = localYmd.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay(); // 0=Dom..6=Sab
  const cfg =
    config && typeof config === 'object' && !Array.isArray(config)
      ? (config as { workDays?: number[]; anchorDate?: string })
      : {};

  if (scheduleType === '12x36') {
    if (cfg.anchorDate) {
      const [ay, am, ad] = cfg.anchorDate.split('-').map(Number);
      const diffDays = Math.round(
        (Date.UTC(y!, m! - 1, d!) - Date.UTC(ay!, am! - 1, ad!)) / 86_400_000,
      );
      return ((diffDays % 2) + 2) % 2 === 0;
    }
    return true;
  }

  if (Array.isArray(cfg.workDays) && cfg.workDays.length > 0) {
    return cfg.workDays.includes(dow);
  }

  if (scheduleType === '6x1') {
    return dow !== 0;
  }
  // 5x2 / flexible padrao seg-sex
  return dow >= 1 && dow <= 5;
}

export async function getPanelLiveStatus(organizationId: string): Promise<PanelLiveStatusDTO> {
  const supabase = await createSupabaseServerClient();
  const now = new Date();
  const nowUtc = now.toISOString();

  // Janela de 30 horas para cobrir fusos brasileiros e viradas de dia
  const windowStart = new Date(now.getTime() - 30 * 3600_000).toISOString();
  const todayUtc = nowUtc.slice(0, 10);
  const yesterdayUtc = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const tomorrowUtc = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);

  const [employeesRes, punchesRes, vacationsRes, holidaysRes] = await Promise.all([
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
          break_minutes,
          entry_time,
          exit_time,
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
      .select('employee_id, punched_at')
      .eq('organization_id', organizationId)
      .gte('punched_at', windowStart)
      .order('punched_at', { ascending: true }),
    supabase
      .from('vacation_requests')
      .select('employee_id, start_date, end_date')
      .eq('organization_id', organizationId)
      .eq('status', 'APPROVED')
      .lte('start_date', tomorrowUtc)
      .gte('end_date', yesterdayUtc),
    supabase
      .from('holidays')
      .select('holiday_date, branch_id')
      .eq('organization_id', organizationId)
      .gte('holiday_date', yesterdayUtc)
      .lte('holiday_date', tomorrowUtc),
  ]);

  const punchesByEmp = new Map<string, string[]>();
  for (const p of punchesRes.data ?? []) {
    const list = punchesByEmp.get(p.employee_id);
    if (list) list.push(p.punched_at);
    else punchesByEmp.set(p.employee_id, [p.punched_at]);
  }

  const vacationsByEmp = new Map<string, Array<{ start: string; end: string }>>();
  for (const v of vacationsRes.data ?? []) {
    const list = vacationsByEmp.get(v.employee_id);
    const item = { start: v.start_date, end: v.end_date };
    if (list) list.push(item);
    else vacationsByEmp.set(v.employee_id, [item]);
  }

  const holidayRows = holidaysRes.data ?? [];
  const branchMap = new Map<string, string>();
  const employees: LiveEmployeeItemDTO[] = [];

  for (const row of employeesRes.data ?? []) {
    const branch = Array.isArray(row.branches) ? row.branches[0]! : row.branches;
    const sched = Array.isArray(row.work_schedules)
      ? row.work_schedules[0]!
      : row.work_schedules;

    branchMap.set(branch.id, branch.name);

    const localToday = getLocalDateYmd(now, branch.timezone);
    const allEmpPunches = punchesByEmp.get(row.id) ?? [];
    // Filtra apenas batidas cuja data local no fuso da filial corresponde a hoje
    const todayPunches = allEmpPunches.filter(
      (utc) => getLocalDateYmd(new Date(utc), branch.timezone) === localToday,
    );

    const empVacations = vacationsByEmp.get(row.id) ?? [];
    const isOnVacation = empVacations.some(
      (v) => localToday >= v.start && localToday <= v.end,
    );

    const isHoliday = holidayRows.some(
      (h) =>
        h.holiday_date === localToday &&
        (h.branch_id === null || h.branch_id === branch.id),
    );

    const isExpectedWorkDay = isExpectedDayForSchedule(
      localToday,
      sched.schedule_type,
      sched.config,
      isHoliday,
    );

    const classification = classifyEmployeeLiveStatus({
      punchesUtc: todayPunches,
      nowUtc,
      timezone: branch.timezone,
      isOnVacation,
      isExpectedWorkDay,
      entryTimeMinutes: parseHhmmToMinutes(sched.entry_time),
      exitTimeMinutes: parseHhmmToMinutes(sched.exit_time),
      breakMinutes: sched.break_minutes,
      lateToleranceMinutes: sched.tolerance_daily_minutes ?? 10,
    });

    employees.push({
      employeeId: row.id,
      fullName: row.full_name,
      cpf: row.cpf.trim(),
      branchId: branch.id,
      branchName: branch.name,
      branchTimezone: branch.timezone,
      scheduleName: sched.name,
      ...classification,
    });
  }

  // Garante referencia a todayUtc usada para debug/auditoria se necessario
  void todayUtc;

  const branches = Array.from(branchMap.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    generatedAtUtc: nowUtc,
    summary: summarizeLiveTeam(employees),
    branches,
    employees,
  };
}
