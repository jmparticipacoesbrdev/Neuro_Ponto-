import 'server-only';
import { calculateDay } from './calculate-day';
import { parseIsoDateToUtcDayNumber } from './timezone';
import type {
  ApprovedAdjustment,
  DailyCalculationResult,
  PunchEvent,
  WorkSchedule,
} from './types';

export interface CalculateMonthInput {
  referenceMonth: string; // YYYY-MM
  periodStart: string;    // YYYY-MM-DD
  periodEnd: string;      // YYYY-MM-DD
  timeZone: string;
  schedule: WorkSchedule;
  holidays: string[];     // YYYY-MM-DD[]
  vacationDates?: string[]; // YYYY-MM-DD[]
  punches: PunchEvent[];
  adjustments?: ApprovedAdjustment[];
  /** D5: data de admissão (YYYY-MM-DD); dias anteriores ficam fora do contrato. */
  employmentStart?: string;
  /** D5: data de desligamento (YYYY-MM-DD); dias posteriores ficam fora do contrato. */
  employmentEnd?: string | null;
}

export interface MonthlyTotals {
  workedClockMinutes: number;
  expectedMinutes: number;
  nightClockMinutes: number;
  nightExtensionMinutes: number;
  nightReductionMinutes: number;
  totalComputedMinutes: number;
  overtime50Minutes: number;
  overtime100Minutes: number;
  deficitMinutes: number;
  excusedMinutes: number;
  intrajornadaDeficitMinutes: number;
  incompleteDaysCount: number;
  adjustedDaysCount: number;
}

export interface MonthlyCalculationResult {
  referenceMonth: string;
  periodStart: string;
  periodEnd: string;
  days: DailyCalculationResult[];
  totals: MonthlyTotals;
}

function formatUtcDayNumberToIsoDate(dayNumber: number): string {
  const d = new Date(dayNumber * 86_400_000);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function calculateMonth(input: CalculateMonthInput): MonthlyCalculationResult {
  const {
    referenceMonth,
    periodStart,
    periodEnd,
    timeZone,
    schedule,
    holidays,
    vacationDates = [],
    punches,
    adjustments = [],
    employmentStart,
    employmentEnd,
  } = input;

  const startDay = parseIsoDateToUtcDayNumber(periodStart);
  const endDay = parseIsoDateToUtcDayNumber(periodEnd);
  if (endDay < startDay) {
    throw new Error(`Invalid period: ${periodStart} > ${periodEnd}`);
  }

  const holidaySet = new Set(holidays);
  const vacationSet = new Set(vacationDates);
  const days: DailyCalculationResult[] = [];

  const totals: MonthlyTotals = {
    workedClockMinutes: 0,
    expectedMinutes: 0,
    nightClockMinutes: 0,
    nightExtensionMinutes: 0,
    nightReductionMinutes: 0,
    totalComputedMinutes: 0,
    overtime50Minutes: 0,
    overtime100Minutes: 0,
    deficitMinutes: 0,
    excusedMinutes: 0,
    intrajornadaDeficitMinutes: 0,
    incompleteDaysCount: 0,
    adjustedDaysCount: 0,
  };

  // An overnight exit belongs to the shift that consumed it, never to two days.
  const consumed = new Set<string>();
  for (let dayNum = startDay; dayNum <= endDay; dayNum++) {
    const shiftDate = formatUtcDayNumberToIsoDate(dayNum);
    const dayResult = calculateDay({
      shiftDate,
      timeZone,
      schedule,
      punches: punches.filter(p => !consumed.has(p.id)),
      adjustments,
      isHoliday: holidaySet.has(shiftDate),
      isVacation: vacationSet.has(shiftDate),
      isOutsideEmployment:
        (employmentStart !== undefined && shiftDate < employmentStart) ||
        (employmentEnd != null && shiftDate > employmentEnd),
    });

    days.push(dayResult);
    for (const pair of dayResult.pairs) {
      consumed.add(pair.entryPunchId);
      consumed.add(pair.exitPunchId);
    }

    totals.workedClockMinutes += dayResult.workedClockMinutes;
    totals.expectedMinutes += dayResult.expectedMinutes;
    totals.nightClockMinutes += dayResult.nightClockMinutes;
    totals.nightExtensionMinutes += dayResult.nightExtensionMinutes;
    totals.nightReductionMinutes += dayResult.nightReductionMinutes;
    totals.totalComputedMinutes += dayResult.totalComputedMinutes;
    totals.deficitMinutes += dayResult.deficitMinutes;
    totals.excusedMinutes += dayResult.excusedMinutes;
    totals.intrajornadaDeficitMinutes += dayResult.intrajornadaDeficitMinutes;

    if (dayResult.flags.includes('WORK_ON_REST_DAY')) {
      totals.overtime100Minutes += dayResult.overtimeMinutes;
    } else {
      totals.overtime50Minutes += dayResult.overtimeMinutes;
    }

    if (dayResult.status === 'INCOMPLETE_PUNCHES') {
      totals.incompleteDaysCount += 1;
    }
    if (dayResult.flags.includes('HAS_ADJUSTMENTS')) {
      totals.adjustedDaysCount += 1;
    }
  }

  return {
    referenceMonth,
    periodStart,
    periodEnd,
    days,
    totals,
  };
}
