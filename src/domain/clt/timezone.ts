const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_REGEX = /^(\d{2}):(\d{2})(?::\d{2})?$/;

export function parseIsoDateToUtcDayNumber(dateStr: string): number {
  const match = DATE_REGEX.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function diffCalendarDays(dateA: string, dateB: string): number {
  return parseIsoDateToUtcDayNumber(dateA) - parseIsoDateToUtcDayNumber(dateB);
}

export function getDayOfWeek(dateStr: string): number {
  const match = DATE_REGEX.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function parseTimeToMinutes(timeStr: string): number {
  const match = TIME_REGEX.exec(timeStr.trim());
  if (!match) {
    throw new Error(`Invalid HH:MM time: ${timeStr}`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error(`Time out of range: ${timeStr}`);
  }
  return hour * 60 + minute;
}

export interface LocalDateTimeParts {
  dateStr: string;
  hour: number;
  minute: number;
  relativeMinute: number;
}

const localFormatters = new Map<string, Intl.DateTimeFormat>();

export function toRelativeMinuteInTimeZone(
  utcIso: string,
  shiftDate: string,
  timeZone: string,
): LocalDateTimeParts {
  const date = new Date(utcIso);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid UTC timestamp: ${utcIso}`);
  }

  const formatter = localFormatters.get(timeZone) ?? new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  localFormatters.set(timeZone, formatter);
  const parts = formatter.formatToParts(date);
  const getPart = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((p) => p.type === type);
    if (!found) {
      throw new Error(`Missing date part ${type} for timestamp ${utcIso}`);
    }
    return found.value;
  };

  const year = getPart('year');
  const month = getPart('month');
  const day = getPart('day');
  const hour = Number(getPart('hour'));
  const minute = Number(getPart('minute'));
  const dateStr = `${year}-${month}-${day}`;

  const dayOffset = diffCalendarDays(dateStr, shiftDate);
  const relativeMinute = dayOffset * 1440 + hour * 60 + minute;

  return { dateStr, hour, minute, relativeMinute };
}
