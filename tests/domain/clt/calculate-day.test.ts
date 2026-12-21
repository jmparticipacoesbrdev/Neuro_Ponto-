import { describe, expect, it } from 'vitest';
import { calculateDay, type PunchEvent, type WorkSchedule } from '@/domain/clt';

const TZ = 'America/Sao_Paulo';

const schedule5x2: WorkSchedule = {
  scheduleType: '5x2',
  dailyExpectedMinutes: 480,
  breakMinutes: 60,
  entryTime: '08:00',
  exitTime: '17:00',
  tolerancePerPunchMinutes: 5,
  toleranceDailyMinutes: 10,
  config: {
    workDays: [1, 2, 3, 4, 5],
    minIntrajornadaMinutes: 60,
    nightExtensionEnabled: true,
  },
};

// Helper: cria timestamp UTC correspondente a um horario local em America/Sao_Paulo (-03:00 em 2026)
function sp(date: string, time: string): string {
  return `${date}T${time}:00-03:00`;
}

function punch(
  id: string,
  iso: string,
  extra?: Partial<PunchEvent>,
): PunchEvent {
  return {
    id,
    punchedAtUtc: new Date(iso).toISOString(),
    punchType: null,
    geofenceStatus: 'INSIDE',
    ...extra,
  };
}

describe('CLT calculateDay — Slice 3a: 5x2 baseline, DAY_OFF, ABSENT, WORK_ON_REST_DAY', () => {
  it('calculates an exact 5x2 workday (08:00-12:00 / 13:00-17:00) ignoring punchType metadata', () => {
    // 2026-12-15 is Tuesday (day 2)
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        // Deliberadamente fora de ordem e com punchType trocado para provar pareamento cronologico puro
        punch('p3', sp('2026-12-15', '13:00'), { punchType: 'OUT' }),
        punch('p1', sp('2026-12-15', '08:00'), { punchType: 'BREAK_OUT' }),
        punch('p4', sp('2026-12-15', '17:00'), { punchType: 'IN' }),
        punch('p2', sp('2026-12-15', '12:00'), { punchType: null }),
      ],
    });

    expect(result.shiftDate).toBe('2026-12-15');
    expect(result.status).toBe('OK');
    expect(result.pairs).toHaveLength(2);
    expect(result.pairs[0]).toMatchObject({
      entryPunchId: 'p1',
      exitPunchId: 'p2',
      entryMinute: 480,
      exitMinute: 720,
      durationMinutes: 240,
    });
    expect(result.pairs[1]).toMatchObject({
      entryPunchId: 'p3',
      exitPunchId: 'p4',
      entryMinute: 780,
      exitMinute: 1020,
      durationMinutes: 240,
    });
    expect(result.workedClockMinutes).toBe(480);
    expect(result.nightClockMinutes).toBe(0);
    expect(result.nightReductionMinutes).toBe(0);
    expect(result.totalComputedMinutes).toBe(480);
    expect(result.expectedMinutes).toBe(480);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.deficitMinutes).toBe(0);
    expect(result.breakTakenMinutes).toBe(60);
    expect(result.maxBreakMinutes).toBe(60);
    expect(result.intrajornadaDeficitMinutes).toBe(0);
    expect(result.flags).toEqual([]);
  });

  it('returns DAY_OFF on rest days with no punches', () => {
    // 2026-12-13 is Sunday (day 0)
    const result = calculateDay({
      shiftDate: '2026-12-13',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [],
    });

    expect(result.status).toBe('DAY_OFF');
    expect(result.expectedMinutes).toBe(0);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.deficitMinutes).toBe(0);
    expect(result.flags).toEqual([]);
  });

  it('returns ABSENT on scheduled workdays with no punches', () => {
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [],
    });

    expect(result.status).toBe('ABSENT');
    expect(result.expectedMinutes).toBe(480);
    expect(result.deficitMinutes).toBe(480);
    expect(result.overtimeMinutes).toBe(0);
  });

  it('emits WORK_ON_REST_DAY and puts all computed time into overtime when working on a rest day', () => {
    // 2026-12-13 is Sunday — 5 min worked should NOT be absorbed by tolerance
    const result = calculateDay({
      shiftDate: '2026-12-13',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-13', '09:00')),
        punch('p2', sp('2026-12-13', '11:00')),
      ],
    });

    expect(result.status).toBe('OK');
    expect(result.expectedMinutes).toBe(0);
    expect(result.workedClockMinutes).toBe(120);
    expect(result.overtimeMinutes).toBe(120);
    expect(result.deficitMinutes).toBe(0);
    expect(result.toleranceApplied).toBe(false);
    expect(result.flags).toContain('WORK_ON_REST_DAY');
  });
});

describe('CLT calculateDay — Slice 3b: Art. 58 §1º / Sumula 366 tolerance & flexible schedule', () => {
  it('applies tolerance when individual deltas <= 5 min and daily sum <= 10 min (flexible break)', () => {
    // Escala 08:00-17:00 com 60 min de intervalo flexivel (almoco 12:30-13:30 = 60 min -> breakDelta 0)
    // Entrada 07:56 (delta 4), saida 17:05 (delta 5) -> soma 9 <= 10, trabalhado 489 min -> absorvido
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '07:56')),
        punch('p2', sp('2026-12-15', '12:30')),
        punch('p3', sp('2026-12-15', '13:30')),
        punch('p4', sp('2026-12-15', '17:05')),
      ],
    });

    expect(result.workedClockMinutes).toBe(489);
    expect(result.toleranceApplied).toBe(true);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.deficitMinutes).toBe(0);
  });

  it('computes full excess under Sumula 366 when a single punch exceeds 5 minutes', () => {
    // Entrada 07:54 (delta 6 > 5) -> computa integralmente os 6 min de extra
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '07:54')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '17:00')),
      ],
    });

    expect(result.workedClockMinutes).toBe(486);
    expect(result.toleranceApplied).toBe(false);
    expect(result.overtimeMinutes).toBe(6);
    expect(result.deficitMinutes).toBe(0);
  });

  it('computes full balance under Sumula 366 when daily sum exceeds 10 minutes even if each delta <= 5', () => {
    // Entrada 07:56 (4), intervalo 56 min (breakDelta 4), saida 17:04 (4) -> soma 12 > 10
    // Trabalhado: 07:56-12:00 (244) + 12:56-17:04 (248) = 492 min -> 12 min de extra integral
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '07:56')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '12:56')),
        punch('p4', sp('2026-12-15', '17:04')),
      ],
    });

    expect(result.workedClockMinutes).toBe(492);
    expect(result.toleranceApplied).toBe(false);
    expect(result.overtimeMinutes).toBe(12);
    expect(result.deficitMinutes).toBe(0);
  });

  it('enforces 5-min punch tolerance on fixed breakStartTime/breakEndTime when configured', () => {
    const fixedBreakSchedule: WorkSchedule = {
      ...schedule5x2,
      config: {
        ...schedule5x2.config,
        breakStartTime: '12:00',
        breakEndTime: '13:00',
      },
    };

    // Saida para almoco 12:06 (delta 6 > 5) e retorno 13:00 (delta 0) -> estoura limite por marcacao
    // Trabalhado = 246 + 240 = 486 -> 6 min de extra integral
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: fixedBreakSchedule,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '12:06')),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '17:00')),
      ],
    });

    expect(result.toleranceApplied).toBe(false);
    expect(result.overtimeMinutes).toBe(6);
  });

  it('applies daily 10-min tolerance on flexible schedules without per-punch anchor', () => {
    const flexibleSchedule: WorkSchedule = {
      scheduleType: 'flexible',
      dailyExpectedMinutes: 480,
      breakMinutes: 60,
      entryTime: null,
      exitTime: null,
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        workDays: [1, 2, 3, 4, 5],
        minIntrajornadaMinutes: 60,
        nightExtensionEnabled: true,
      },
    };

    // Entrou as 10:15, trabalhou 472 min (deficit de 8 min <= 10 min) -> absorvido
    const within = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: flexibleSchedule,
      punches: [
        punch('p1', sp('2026-12-15', '10:15')),
        punch('p2', sp('2026-12-15', '14:15')),
        punch('p3', sp('2026-12-15', '15:15')),
        punch('p4', sp('2026-12-15', '19:07')),
      ],
    });

    expect(within.workedClockMinutes).toBe(472);
    expect(within.toleranceApplied).toBe(true);
    expect(within.deficitMinutes).toBe(0);
    expect(within.overtimeMinutes).toBe(0);

    // Trabalhou 469 min (deficit de 11 min > 10 min) -> deficit integral de 11 min
    const exceeded = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: flexibleSchedule,
      punches: [
        punch('p1', sp('2026-12-15', '10:15')),
        punch('p2', sp('2026-12-15', '14:15')),
        punch('p3', sp('2026-12-15', '15:15')),
        punch('p4', sp('2026-12-15', '19:04')),
      ],
    });

    expect(exceeded.workedClockMinutes).toBe(469);
    expect(exceeded.toleranceApplied).toBe(false);
    expect(exceeded.deficitMinutes).toBe(11);
  });
});

describe('CLT calculateDay — Slice 3c: Art. 71 intrajornada (maxBreakMinutes) & 12x36 break modes', () => {
  it('validates Art. 71 using the longest continuous break (two 35-min breaks fail 60-min requirement)', () => {
    // 08:00-11:00 (180), pausa 35 min, 11:35-14:35 (180), pausa 35 min, 15:10-17:10 (120) -> 480 min trabalhados
    // breakTaken = 70 min, maxBreak = 35 min -> deficit intrajornada = 60 - 35 = 25 min!
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '11:00')),
        punch('p3', sp('2026-12-15', '11:35')),
        punch('p4', sp('2026-12-15', '14:35')),
        punch('p5', sp('2026-12-15', '15:10')),
        punch('p6', sp('2026-12-15', '17:10')),
      ],
    });

    expect(result.workedClockMinutes).toBe(480);
    expect(result.breakTakenMinutes).toBe(70);
    expect(result.maxBreakMinutes).toBe(35);
    expect(result.intrajornadaDeficitMinutes).toBe(25);
    expect(result.flags).toContain('INTRAJORNADA_VIOLATION');
  });

  it('requires 15 min break for >4h up to 6h shifts and 0 for <=4h shifts', () => {
    // 5h sem intervalo -> deficit 15 min
    const fiveHours = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '13:00')),
      ],
    });
    expect(fiveHours.intrajornadaDeficitMinutes).toBe(15);
    expect(fiveHours.flags).toContain('INTRAJORNADA_VIOLATION');

    // 4h sem intervalo -> ok
    const fourHours = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '12:00')),
      ],
    });
    expect(fourHours.intrajornadaDeficitMinutes).toBe(0);
    expect(fourHours.flags).not.toContain('INTRAJORNADA_VIOLATION');
  });

  it('handles 12x36 TAKEN (expected 660, break 60) vs INDEMNIFIED (expected 720, no Art. 71 violation)', () => {
    const schedule12x36Taken: WorkSchedule = {
      scheduleType: '12x36',
      dailyExpectedMinutes: 660,
      breakMinutes: 60,
      entryTime: '07:00',
      exitTime: '19:00',
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        anchorDate: '2026-12-15',
        breakMode: 'TAKEN',
        minIntrajornadaMinutes: 60,
        nightExtensionEnabled: false,
      },
    };

    const takenOk = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule12x36Taken,
      punches: [
        punch('p1', sp('2026-12-15', '07:00')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '19:00')),
      ],
    });
    expect(takenOk.expectedMinutes).toBe(660);
    expect(takenOk.workedClockMinutes).toBe(660);
    expect(takenOk.deficitMinutes).toBe(0);
    expect(takenOk.intrajornadaDeficitMinutes).toBe(0);

    // Dia seguinte (2026-12-16) e folga na 12x36
    const dayOff = calculateDay({
      shiftDate: '2026-12-16',
      timeZone: TZ,
      schedule: schedule12x36Taken,
      punches: [],
    });
    expect(dayOff.status).toBe('DAY_OFF');
    expect(dayOff.expectedMinutes).toBe(0);

    const schedule12x36Indemnified: WorkSchedule = {
      ...schedule12x36Taken,
      dailyExpectedMinutes: 720,
      breakMinutes: 0,
      config: {
        ...schedule12x36Taken.config,
        breakMode: 'INDEMNIFIED',
      },
    };

    const indemnified = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule12x36Indemnified,
      punches: [
        punch('p1', sp('2026-12-15', '07:00')),
        punch('p2', sp('2026-12-15', '19:00')),
      ],
    });
    expect(indemnified.expectedMinutes).toBe(720);
    expect(indemnified.workedClockMinutes).toBe(720);
    expect(indemnified.deficitMinutes).toBe(0);
    expect(indemnified.intrajornadaDeficitMinutes).toBe(0);
    expect(indemnified.flags).not.toContain('INTRAJORNADA_VIOLATION');
  });
});

describe('CLT calculateDay — Slice 3d: Art. 73 night shift, Sumula 60 II extension & 12x36 overnight', () => {
  it('computes reduced night hour (22:00-05:00 = 420 clock min -> +60 fictitious = 480 computed)', () => {
    const nightSchedule: WorkSchedule = {
      scheduleType: '5x2',
      dailyExpectedMinutes: 480,
      breakMinutes: 0,
      entryTime: '22:00',
      exitTime: '05:00',
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        workDays: [1, 2, 3, 4, 5],
        minIntrajornadaMinutes: 60,
        nightExtensionEnabled: true,
      },
    };

    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: nightSchedule,
      punches: [
        punch('p1', sp('2026-12-15', '22:00')),
        punch('p2', sp('2026-12-16', '05:00')),
      ],
    });

    expect(result.workedClockMinutes).toBe(420);
    expect(result.nightClockMinutes).toBe(420);
    expect(result.nightExtensionMinutes).toBe(0);
    expect(result.nightReductionMinutes).toBe(60);
    expect(result.totalComputedMinutes).toBe(480);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.deficitMinutes).toBe(0);
  });

  it('preserves Sumula 60 II night extension after 05:00 even with an intrajornada break in the middle (excluding break from eligible night clock)', () => {
    const night5x2: WorkSchedule = {
      scheduleType: '5x2',
      dailyExpectedMinutes: 480,
      breakMinutes: 60,
      entryTime: '22:00',
      exitTime: '06:00',
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        workDays: [1, 2, 3, 4, 5],
        minIntrajornadaMinutes: 60,
        nightExtensionEnabled: true,
      },
    };

    // 22:00-01:00 (180 noturno) | intervalo 01:00-02:00 (60, fora da soma!) | 02:00-07:00 (180 noturno + 120 prorrogacao pos-05h)
    // workedClock = 480, nightClock = 360, nightExtension = 120, eligible = 480, reduction = Math.round(480/7) = 69
    // totalComputed = 480 + 69 = 549 -> overtime = 69
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: night5x2,
      punches: [
        punch('p1', sp('2026-12-15', '22:03')), // dentro da tolerancia de 22:00 (<= 22:05) -> cumpre nucleo noturno!
        punch('p2', sp('2026-12-16', '01:00')),
        punch('p3', sp('2026-12-16', '02:00')),
        punch('p4', sp('2026-12-16', '07:00')),
      ],
    });

    expect(result.workedClockMinutes).toBe(477);
    expect(result.nightClockMinutes).toBe(357);
    expect(result.nightExtensionMinutes).toBe(120);
    expect(result.nightReductionMinutes).toBe(Math.round(477 / 7)); // 68
    expect(result.totalComputedMinutes).toBe(477 + 68);
    expect(result.intrajornadaDeficitMinutes).toBe(0);
  });

  it('defaults nightExtensionEnabled to false on 12x36 overnight shifts (Art. 59-A CLT) while still computing 22:00-05:00 reduction', () => {
    const overnight12x36: WorkSchedule = {
      scheduleType: '12x36',
      dailyExpectedMinutes: 660,
      breakMinutes: 60,
      entryTime: '19:00',
      exitTime: '07:00',
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        anchorDate: '2026-12-15',
        breakMode: 'TAKEN',
        minIntrajornadaMinutes: 60,
        // nightExtensionEnabled omitido -> default false para 12x36
      },
    };

    // 19:00-01:00 (360 clock, 180 noturno) | 01:00-02:00 pausa | 02:00-07:00 (300 clock, 180 noturno, 120 pos-05h NAO prorrogado)
    // nightClock = 360, nightExtension = 0, nightReduction = Math.round(360/7) = 51
    // workedClock = 660, totalComputed = 711, expected = 660 -> overtime = 51 (nao engolido por tolerancia!)
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: overnight12x36,
      punches: [
        punch('p1', sp('2026-12-15', '19:00')),
        punch('p2', sp('2026-12-16', '01:00')),
        punch('p3', sp('2026-12-16', '02:00')),
        punch('p4', sp('2026-12-16', '07:00')),
      ],
    });

    expect(result.workedClockMinutes).toBe(660);
    expect(result.nightClockMinutes).toBe(360);
    expect(result.nightExtensionMinutes).toBe(0);
    expect(result.nightReductionMinutes).toBe(51);
    expect(result.totalComputedMinutes).toBe(711);
    expect(result.overtimeMinutes).toBe(51);
    expect(result.toleranceApplied).toBe(false);
  });
});

describe('CLT calculateDay — Slice 3e: Incomplete punches, excessive pair sanity check, 6x1 & geofence flags', () => {
  it('marks odd punches as INCOMPLETE_PUNCHES without inventing an exit', () => {
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
      ],
    });

    expect(result.status).toBe('INCOMPLETE_PUNCHES');
    expect(result.pairs).toHaveLength(1);
    expect(result.unpairedPunchIds).toEqual(['p3']);
    expect(result.workedClockMinutes).toBe(240);
    expect(result.flags).toContain('INCOMPLETE_PUNCHES');
  });

  it('emits EXCESSIVE_PAIR_DURATION when a single continuous pair exceeds 14 hours (840 min)', () => {
    // 08:00 -> 23:00 sem intervalo = 900 min (> 840 min)
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '23:00')),
      ],
    });

    expect(result.workedClockMinutes).toBe(900);
    expect(result.flags).toContain('EXCESSIVE_PAIR_DURATION');
    expect(result.flags).toContain('INTRAJORNADA_VIOLATION');
  });

  it('propagates GEOFENCE_OUT_OF_RANGE and GEOFENCE_NO_LOCATION flags from shift punches', () => {
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00'), { geofenceStatus: 'OUT_OF_RANGE' }),
        punch('p2', sp('2026-12-15', '12:00'), { geofenceStatus: 'NO_LOCATION' }),
        punch('p3', sp('2026-12-15', '13:00'), { geofenceStatus: 'INSIDE' }),
        punch('p4', sp('2026-12-15', '17:00'), { geofenceStatus: 'INSIDE' }),
      ],
    });

    expect(result.flags).toContain('GEOFENCE_OUT_OF_RANGE');
    expect(result.flags).toContain('GEOFENCE_NO_LOCATION');
  });

  it('não alerta GPS quando o local foi comprovado por outro método (rede da empresa)', () => {
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00'), { geofenceStatus: 'NO_LOCATION', locationVerification: 'NETWORK' }),
        punch('p2', sp('2026-12-15', '12:00'), { geofenceStatus: 'OUT_OF_RANGE', locationVerification: 'NETWORK' }),
        punch('p3', sp('2026-12-15', '13:00'), { geofenceStatus: 'NOT_REQUIRED', locationVerification: 'QR' }),
        punch('p4', sp('2026-12-15', '17:00'), { geofenceStatus: 'INSIDE', locationVerification: 'GPS' }),
      ],
    });

    expect(result.flags).not.toContain('GEOFENCE_OUT_OF_RANGE');
    expect(result.flags).not.toContain('GEOFENCE_NO_LOCATION');
    expect(result.flags).not.toContain('LOCATION_NOT_VERIFIED');
  });

  it('alerta LOCATION_NOT_VERIFIED em batida AUDIT sem comprovação e sem GPS entre os métodos', () => {
    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00'), { geofenceStatus: 'NOT_REQUIRED', locationVerification: 'UNVERIFIED' }),
        punch('p2', sp('2026-12-15', '12:00'), { geofenceStatus: 'OUT_OF_RANGE', locationVerification: 'UNVERIFIED' }),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '17:00')),
      ],
    });

    expect(result.flags).toContain('LOCATION_NOT_VERIFIED');
    expect(result.flags).toContain('GEOFENCE_OUT_OF_RANGE');
  });

  it('supports 6x1 schedule with Saturday as workday and Sunday as rest day', () => {
    const schedule6x1: WorkSchedule = {
      scheduleType: '6x1',
      dailyExpectedMinutes: 440,
      breakMinutes: 60,
      entryTime: '08:00',
      exitTime: '16:20',
      tolerancePerPunchMinutes: 5,
      toleranceDailyMinutes: 10,
      config: {
        workDays: [1, 2, 3, 4, 5, 6],
        minIntrajornadaMinutes: 60,
        nightExtensionEnabled: true,
      },
    };

    // 2026-12-12 is Saturday (day 6)
    const sat = calculateDay({
      shiftDate: '2026-12-12',
      timeZone: TZ,
      schedule: schedule6x1,
      punches: [
        punch('p1', sp('2026-12-12', '08:00')),
        punch('p2', sp('2026-12-12', '12:00')),
        punch('p3', sp('2026-12-12', '13:00')),
        punch('p4', sp('2026-12-12', '16:20')),
      ],
    });
    expect(sat.status).toBe('OK');
    expect(sat.expectedMinutes).toBe(440);
    expect(sat.workedClockMinutes).toBe(440);
    expect(sat.overtimeMinutes).toBe(0);
    expect(sat.deficitMinutes).toBe(0);

    // 2026-12-13 is Sunday (day 0)
    const sun = calculateDay({
      shiftDate: '2026-12-13',
      timeZone: TZ,
      schedule: schedule6x1,
      punches: [],
    });
    expect(sun.status).toBe('DAY_OFF');
    expect(sun.expectedMinutes).toBe(0);
  });
});
