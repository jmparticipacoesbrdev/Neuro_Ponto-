import { describe, expect, it } from 'vitest';
import { resolveCurrentShift } from '@/domain/clt/current-shift';
import type { PunchEvent } from '@/domain/clt';

const TZ = 'America/Sao_Paulo';
const TODAY = '2026-11-11';

const at = (date: string, time: string) => new Date(`${date}T${time}:00-03:00`);
const punches = (...list: Array<[string, string]>): PunchEvent[] =>
  list.map(([date, time]) => ({
    id: `${date} ${time}`,
    punchedAtUtc: at(date, time).toISOString(),
    punchType: null,
    geofenceStatus: 'INSIDE',
  }));

function resolve(events: PunchEvent[], nowTime: string, entryTime: string | null, exitTime: string | null) {
  const result = resolveCurrentShift({
    punches: events,
    now: at(TODAY, nowTime),
    todayDate: TODAY,
    timeZone: TZ,
    entryTime,
    exitTime,
  });
  return { shiftDate: result.shiftDate, ids: [...result.punchIds] };
}

describe('resolveCurrentShift', () => {
  const ontem = '2026-11-10';

  it('turno noturno aberto continua sendo o atual depois da meia-noite', () => {
    // A saída das 05:00 de ontem é do turno de anteontem e não entra.
    const events = punches(['2026-11-09', '22:00'], [ontem, '05:00'], [ontem, '22:00']);
    expect(resolve(events, '02:00', '22:00', '05:00')).toEqual({ shiftDate: ontem, ids: [`${ontem} 22:00`] });
  });

  it('mantém o turno noturno durante o intervalo, inclusive o iniciado antes da meia-noite', () => {
    const events = punches([ontem, '22:00'], [ontem, '23:50']);
    expect(resolve(events, '00:20', '22:00', '05:00').shiftDate).toBe(ontem);
  });

  it('a saída da madrugada fica no turno de ontem e não vira entrada de hoje', () => {
    const events = punches([ontem, '22:00'], [TODAY, '05:00']);
    expect(resolve(events, '05:01', '22:00', '05:00')).toEqual({
      shiftDate: ontem,
      ids: [`${ontem} 22:00`, `${TODAY} 05:00`],
    });
    expect(resolve(events, '15:00', '22:00', '05:00')).toEqual({ shiftDate: TODAY, ids: [] });
  });

  it('a nova entrada da noite abre o turno de hoje', () => {
    const events = punches([ontem, '22:00'], [TODAY, '05:00'], [TODAY, '21:55']);
    expect(resolve(events, '22:10', '22:00', '05:00')).toEqual({ shiftDate: TODAY, ids: [`${TODAY} 21:55`] });
  });

  it('12x36 noturno às 03:00 com intervalo já feito', () => {
    const events = punches([ontem, '19:00'], [TODAY, '00:00'], [TODAY, '01:00']);
    expect(resolve(events, '03:00', '19:00', '07:00')).toEqual({ shiftDate: ontem, ids: events.map((e) => e.id) });
  });

  it('turno diurno: mostra só hoje, mesmo com a saída de ontem esquecida', () => {
    const events = punches([ontem, '08:00'], [TODAY, '08:00'], [TODAY, '12:00']);
    expect(resolve(events, '12:30', '08:00', '17:00')).toEqual({
      shiftDate: TODAY,
      ids: [`${TODAY} 08:00`, `${TODAY} 12:00`],
    });
  });

  it('turno diurno encerrado ontem não aparece depois da meia-noite', () => {
    const events = punches([ontem, '14:00'], [ontem, '23:00']);
    expect(resolve(events, '00:30', '14:00', '23:00')).toEqual({ shiftDate: TODAY, ids: [] });
  });

  it('hora extra que passa da meia-noite segue no turno de ontem, mesmo em horário flexível', () => {
    const events = punches([ontem, '18:00']);
    expect(resolve(events, '01:00', null, null).shiftDate).toBe(ontem);
  });
});
