import { diffCalendarDays, getDayOfWeek, parseTimeToMinutes } from './timezone';
import type { BreakMode12x36, WorkSchedule } from './types';

export interface ResolvedDaySchedule {
  isWorkDay: boolean;
  expectedMinutes: number;
  expectedBreakMinutes: number;
  scheduledEntryMinute: number | null;
  scheduledExitMinute: number | null;
  scheduledBreakStartMinute: number | null;
  scheduledBreakEndMinute: number | null;
  breakMode12x36: BreakMode12x36 | null;
  minIntrajornadaMinutes: number;
  nightExtensionEnabled: boolean;
  maxSinglePairMinutes: number;
}

export function resolveDaySchedule(
  shiftDate: string,
  schedule: WorkSchedule,
  isHoliday = false,
): ResolvedDaySchedule {
  const { scheduleType, config } = schedule;
  const maxSinglePairMinutes = config.maxSinglePairMinutes ?? 840;
  const minIntrajornadaMinutes = config.minIntrajornadaMinutes ?? 60;
  const nightExtensionEnabled =
    config.nightExtensionEnabled ?? (scheduleType !== '12x36');

  let isWorkDay = false;
  if (isHoliday) {
    isWorkDay = false;
  } else if (scheduleType === '12x36') {
    const anchorDate = config.anchorDate;
    if (!anchorDate) {
      throw new Error('12x36 schedule requires config.anchorDate (YYYY-MM-DD)');
    }
    const diff = diffCalendarDays(shiftDate, anchorDate);
    isWorkDay = Math.abs(diff) % 2 === 0;
  } else {
    const workDays =
      config.workDays ?? (scheduleType === '6x1' ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]);
    const dow = getDayOfWeek(shiftDate);
    isWorkDay = workDays.includes(dow);
  }

  let breakMode12x36: BreakMode12x36 | null = null;
  let expectedMinutes = 0;
  let expectedBreakMinutes = 0;

  if (isWorkDay) {
    if (scheduleType === '12x36') {
      breakMode12x36 = config.breakMode ?? 'TAKEN';
      if (breakMode12x36 === 'INDEMNIFIED') {
        expectedMinutes = 720;
        expectedBreakMinutes = 0;
      } else {
        expectedMinutes = 660;
        expectedBreakMinutes = 60;
      }
    } else {
      expectedMinutes = schedule.dailyExpectedMinutes;
      expectedBreakMinutes = schedule.breakMinutes;
    }
  }

  let scheduledEntryMinute: number | null = null;
  let scheduledExitMinute: number | null = null;
  let scheduledBreakStartMinute: number | null = null;
  let scheduledBreakEndMinute: number | null = null;

  if (scheduleType !== 'flexible' && schedule.entryTime && schedule.exitTime) {
    scheduledEntryMinute = parseTimeToMinutes(schedule.entryTime);
    const rawExit = parseTimeToMinutes(schedule.exitTime);
    scheduledExitMinute = rawExit <= scheduledEntryMinute ? rawExit + 1440 : rawExit;

    if (config.breakStartTime && config.breakEndTime) {
      const rawBreakStart = parseTimeToMinutes(config.breakStartTime);
      const rawBreakEnd = parseTimeToMinutes(config.breakEndTime);
      scheduledBreakStartMinute =
        rawBreakStart < scheduledEntryMinute ? rawBreakStart + 1440 : rawBreakStart;
      scheduledBreakEndMinute =
        rawBreakEnd <= scheduledBreakStartMinute ? rawBreakEnd + 1440 : rawBreakEnd;
    }
  }

  return {
    isWorkDay,
    expectedMinutes,
    expectedBreakMinutes,
    scheduledEntryMinute,
    scheduledExitMinute,
    scheduledBreakStartMinute,
    scheduledBreakEndMinute,
    breakMode12x36,
    minIntrajornadaMinutes,
    nightExtensionEnabled,
    maxSinglePairMinutes,
  };
}
