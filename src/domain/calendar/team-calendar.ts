import 'server-only';

export interface WeekBounds {
  weekStart: string;
  weekEnd: string;
  days: string[];
}

export interface CalendarColumnSummary {
  date: string;
  totalExpectedMinutes: number;
  totalWorkedMinutes: number;
  alertsCount: number;
}

const YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseYmdUtc(ymd: string): Date {
  const m = YMD_REGEX.exec(ymd.trim());
  if (!m) {
    throw new Error(`Data inválida (esperado YYYY-MM-DD): ${ymd}`);
  }
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatYmdUtc(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getWeekBounds(anchorYmd: string): WeekBounds {
  const base = parseYmdUtc(anchorYmd);
  const dow = base.getUTCDay(); // 0=Dom..6=Sab
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(base.getTime() + offsetToMonday * 86_400_000);

  const days: string[] = [];
  for (let i = 0; i < 7; i++) {
    days.push(formatYmdUtc(new Date(monday.getTime() + i * 86_400_000)));
  }

  return {
    weekStart: days[0]!,
    weekEnd: days[6]!,
    days,
  };
}

export function shiftWeekStart(weekStartYmd: string, deltaWeeks: number): string {
  const base = parseYmdUtc(weekStartYmd);
  const shifted = new Date(base.getTime() + deltaWeeks * 7 * 86_400_000);
  return formatYmdUtc(shifted);
}

export function summarizeCalendarColumns(
  days: readonly string[],
  rows: ReadonlyArray<{
    cells: ReadonlyArray<{
      date: string;
      expectedMinutes: number;
      workedClockMinutes: number;
      flags: readonly string[];
    }>;
  }>,
): CalendarColumnSummary[] {
  const map = new Map<string, CalendarColumnSummary>();
  for (const date of days) {
    map.set(date, {
      date,
      totalExpectedMinutes: 0,
      totalWorkedMinutes: 0,
      alertsCount: 0,
    });
  }

  for (const row of rows) {
    for (const cell of row.cells) {
      const col = map.get(cell.date);
      if (!col) continue;
      col.totalExpectedMinutes += cell.expectedMinutes;
      col.totalWorkedMinutes += cell.workedClockMinutes;
      if (cell.flags.length > 0) {
        col.alertsCount += 1;
      }
    }
  }

  return days.map((d) => map.get(d)!);
}
