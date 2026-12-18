import { describe, expect, it } from 'vitest';
import {
  getWeekBounds,
  shiftWeekStart,
  summarizeCalendarColumns,
  type CalendarColumnSummary,
} from '@/domain/calendar/team-calendar';

describe('Domínio Calendário Visual — Semana (Seg-Dom) e Totalizadores', () => {
  it('calcula os 7 dias da semana (Segunda a Domingo) a partir de qualquer data âncora', () => {
    // 2026-12-17 é quinta-feira -> semana de 2026-12-14 (seg) a 2026-12-20 (dom)
    const bounds = getWeekBounds('2026-12-17');
    expect(bounds.weekStart).toBe('2026-12-14');
    expect(bounds.weekEnd).toBe('2026-12-20');
    expect(bounds.days).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);

    // Domingo (2026-12-20) pertence à mesma semana (seg 14..dom 20)
    expect(getWeekBounds('2026-12-20').weekStart).toBe('2026-12-14');
  });

  it('navega corretamente para semana anterior e próxima semana', () => {
    expect(shiftWeekStart('2026-12-14', -1)).toBe('2026-12-07');
    expect(shiftWeekStart('2026-12-14', 1)).toBe('2026-12-21');
  });

  it('soma totais trabalhados, previstos e alertas por coluna diária', () => {
    const days = ['2026-12-14', '2026-12-15'];
    const totals: CalendarColumnSummary[] = summarizeCalendarColumns(days, [
      {
        cells: [
          {
            date: '2026-12-14',
            expectedMinutes: 480,
            workedClockMinutes: 500,
            flags: [],
          },
          {
            date: '2026-12-15',
            expectedMinutes: 480,
            workedClockMinutes: 240,
            flags: ['INCOMPLETE_PUNCHES'],
          },
        ],
      },
      {
        cells: [
          {
            date: '2026-12-14',
            expectedMinutes: 480,
            workedClockMinutes: 480,
            flags: [],
          },
          {
            date: '2026-12-15',
            expectedMinutes: 0,
            workedClockMinutes: 0,
            flags: [],
          },
        ],
      },
    ]);

    expect(totals).toEqual([
      { date: '2026-12-14', totalExpectedMinutes: 960, totalWorkedMinutes: 980, alertsCount: 0 },
      { date: '2026-12-15', totalExpectedMinutes: 480, totalWorkedMinutes: 240, alertsCount: 1 },
    ]);
  });
});
