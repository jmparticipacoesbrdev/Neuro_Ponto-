import { formatDayMonth, formatShortDate } from '@/lib/request-labels';

export interface UpcomingEvent {
  id: string;
  kind: 'VACATION' | 'ON_CALL';
  title: string;
  detail: string;
  day: string; // "21"
  month: string; // "dez"
  sortKey: string;
}

function localParts(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
}

/**
 * Próximos eventos do colaborador: férias aprovadas ou em análise que ainda não terminaram e
 * escalas de sobreaviso agendadas que ainda não acabaram, em ordem de início.
 */
export function buildUpcomingEvents(
  input: {
    vacations: Array<{ id: string; status: string; startDate: string; endDate: string; daysCount: number }>;
    onCallShifts: Array<{ id: string; status: string; startsAt: string; endsAt: string; branchTimezone: string }>;
  },
  today: string,
  nowMs: number,
  limit = 4,
): UpcomingEvent[] {
  return [
    ...input.vacations
      .filter((v) => (v.status === 'APPROVED' || v.status === 'PENDING') && v.endDate >= today)
      .map((v) => {
        const [dd, mon] = formatDayMonth(v.startDate).split(' ');
        return {
          id: `vac-${v.id}`,
          kind: 'VACATION' as const,
          title: v.status === 'APPROVED' ? 'Férias' : 'Férias (em análise)',
          detail: `${formatShortDate(v.startDate)} a ${formatShortDate(v.endDate)} · ${v.daysCount} dias`,
          day: dd ?? '',
          month: mon ?? '',
          sortKey: v.startDate,
        };
      }),
    ...input.onCallShifts
      .filter((s) => s.status === 'SCHEDULED' && Date.parse(s.endsAt) >= nowMs)
      .map((s) => {
        const start = localParts(s.startsAt, s.branchTimezone);
        const end = localParts(s.endsAt, s.branchTimezone);
        const [dd, mon] = formatDayMonth(start.date).split(' ');
        return {
          id: `oc-${s.id}`,
          kind: 'ON_CALL' as const,
          title: 'Sobreaviso',
          detail:
            start.date === end.date
              ? `${formatShortDate(start.date)} · ${start.time} às ${end.time}`
              : `${formatShortDate(start.date)} ${start.time} a ${formatShortDate(end.date)} ${end.time}`,
          day: dd ?? '',
          month: mon ?? '',
          sortKey: start.date,
        };
      }),
  ]
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .slice(0, limit);
}
