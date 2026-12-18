import { describe, expect, it } from 'vitest';
import { calculateMonth, type PunchEvent, type WorkSchedule } from '@/domain/clt';

// D5: dias antes da admissão ou depois do desligamento não são jornada esperada nem falta.
const SP = 'America/Sao_Paulo';
const day5x2: WorkSchedule = {
  scheduleType: '5x2',
  dailyExpectedMinutes: 480,
  breakMinutes: 60,
  entryTime: '08:00',
  exitTime: '17:00',
  tolerancePerPunchMinutes: 5,
  toleranceDailyMinutes: 10,
  config: { workDays: [1, 2, 3, 4, 5] },
};
const night12x36: WorkSchedule = {
  ...day5x2,
  scheduleType: '12x36',
  dailyExpectedMinutes: 660,
  entryTime: '19:00',
  exitTime: '07:00',
  config: { anchorDate: '2026-05-31', breakMode: 'TAKEN' },
};

function punch(id: string, iso: string): PunchEvent {
  return { id, punchedAtUtc: iso, punchType: null, geofenceStatus: 'NOT_REQUIRED' };
}

function june(extra: Partial<Parameters<typeof calculateMonth>[0]> = {}) {
  return calculateMonth({
    referenceMonth: '2026-06', periodStart: '2026-06-01', periodEnd: '2026-06-30',
    timeZone: SP, schedule: day5x2, holidays: [], punches: [], ...extra,
  });
}

describe('D5 — limites do contrato no cálculo mensal', () => {
  it('admissão no meio do mês: só os dias úteis desde a admissão são esperados', () => {
    // Junho/2026: 22 dias úteis; a partir de 15/06 (segunda), 12.
    const result = june({ employmentStart: '2026-06-15' });
    expect(result.totals.expectedMinutes).toBe(12 * 480);
    expect(result.totals.deficitMinutes).toBe(12 * 480);
    const before = result.days.filter((d) => d.shiftDate < '2026-06-15');
    expect(before.every((d) => d.status === 'NOT_EMPLOYED' && d.expectedMinutes === 0 && d.deficitMinutes === 0)).toBe(true);
    expect(result.days).toHaveLength(30);
  });

  it('desligamento no meio do mês: os dias após a saída não são esperados', () => {
    const result = june({ employmentEnd: '2026-06-10' });
    expect(result.totals.expectedMinutes).toBe(8 * 480);
    expect(result.days.find((d) => d.shiftDate === '2026-06-11')!.status).toBe('NOT_EMPLOYED');
    expect(result.days.find((d) => d.shiftDate === '2026-06-10')!.status).toBe('ABSENT');
  });

  it('admissão e desligamento no mesmo mês', () => {
    const result = june({ employmentStart: '2026-06-08', employmentEnd: '2026-06-12' });
    expect(result.totals.expectedMinutes).toBe(5 * 480);
  });

  it('12x36 admitida em 31/05: um plantão esperado em maio', () => {
    const result = calculateMonth({
      referenceMonth: '2026-05', periodStart: '2026-05-01', periodEnd: '2026-05-31',
      timeZone: SP, schedule: night12x36, holidays: [], punches: [], employmentStart: '2026-05-31',
    });
    expect(result.totals.expectedMinutes).toBe(660);
  });

  it('batida fora do contrato: flag crítica, nada contado', () => {
    const result = june({
      employmentStart: '2026-06-15',
      punches: [punch('in', '2026-06-10T11:00:00Z'), punch('out', '2026-06-10T20:00:00Z')],
    });
    const day = result.days.find((d) => d.shiftDate === '2026-06-10')!;
    expect(day.status).toBe('NOT_EMPLOYED');
    expect(day.flags).toContain('PUNCH_OUTSIDE_EMPLOYMENT');
    expect(day.workedClockMinutes).toBe(0);
    expect(day.overtimeMinutes).toBe(0);
    expect(result.totals.workedClockMinutes).toBe(0);
  });

  it('sem limites informados, o mês inteiro é calculado como antes', () => {
    expect(june().totals.expectedMinutes).toBe(22 * 480);
    expect(june({ employmentStart: '2026-01-02', employmentEnd: null }).totals.expectedMinutes).toBe(22 * 480);
  });
});
