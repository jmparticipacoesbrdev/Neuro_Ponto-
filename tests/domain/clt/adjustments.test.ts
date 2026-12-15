import { describe, expect, it } from 'vitest';
import {
  calculateDay,
  type ApprovedAdjustment,
  type PunchEvent,
  type WorkSchedule,
} from '@/domain/clt';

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

function sp(date: string, time: string): string {
  return new Date(`${date}T${time}:00-03:00`).toISOString();
}

function punch(id: string, iso: string): PunchEvent {
  return {
    id,
    punchedAtUtc: iso,
    punchType: null,
    geofenceStatus: 'INSIDE',
  };
}

describe('CLT calculateDay — Fase 2A Approved Adjustments', () => {
  it('closes an INCOMPLETE_PUNCHES day when an approved INCLUDE_PUNCH fills the missing exit', () => {
    const adjustments: ApprovedAdjustment[] = [
      {
        id: 'adj-inc-1',
        adjustmentType: 'INCLUDE_PUNCH',
        shiftDate: '2026-12-15',
        requestedPunchedAtUtc: sp('2026-12-15', '17:00'),
        requestedPunchType: 'OUT',
      },
    ];

    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
      ],
      adjustments,
    });

    expect(result.status).toBe('OK');
    expect(result.pairs).toHaveLength(2);
    expect(result.workedClockMinutes).toBe(480);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.deficitMinutes).toBe(0);
    expect(result.includedAdjustmentIds).toEqual(['adj-inc-1']);
    expect(result.disregardedPunchIds).toEqual([]);
    expect(result.flags).toContain('HAS_ADJUSTMENTS');
    expect(result.flags).not.toContain('INCOMPLETE_PUNCHES');
  });

  it('ignores a punch targeted by an approved DISREGARD_PUNCH without mutating original punches', () => {
    const adjustments: ApprovedAdjustment[] = [
      {
        id: 'adj-dis-1',
        adjustmentType: 'DISREGARD_PUNCH',
        shiftDate: '2026-12-15',
        targetPunchId: 'p-accidental',
      },
    ];

    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p-accidental', sp('2026-12-15', '09:15')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '17:00')),
      ],
      adjustments,
    });

    expect(result.status).toBe('OK');
    expect(result.pairs).toHaveLength(2);
    expect(result.workedClockMinutes).toBe(480);
    expect(result.disregardedPunchIds).toEqual(['p-accidental']);
    expect(result.flags).toContain('HAS_ADJUSTMENTS');
  });

  it('marks an absent workday as EXCUSED with zero deficit when full EXCUSED_ABSENCE is approved', () => {
    const adjustments: ApprovedAdjustment[] = [
      {
        id: 'adj-exc-full',
        adjustmentType: 'EXCUSED_ABSENCE',
        shiftDate: '2026-12-15',
        excusedMinutes: null,
        absenceCategory: 'MEDICAL_CERTIFICATE',
      },
    ];

    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [],
      adjustments,
    });

    expect(result.status).toBe('EXCUSED');
    expect(result.expectedMinutes).toBe(480);
    expect(result.deficitMinutes).toBe(0);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.excusedMinutes).toBe(480);
    expect(result.flags).toContain('HAS_ADJUSTMENTS');
  });

  it('reduces deficit with partial EXCUSED_ABSENCE and NEVER turns excused minutes into overtime', () => {
    // Trabalhou 08:00-12:00 + 13:00-16:30 = 450 min (deficit bruto = 30 min)
    // Declaracao medica aprovada de 120 min -> zera os 30 min de deficit, mas NAO gera 90 min de hora extra!
    const adjustments: ApprovedAdjustment[] = [
      {
        id: 'adj-exc-partial',
        adjustmentType: 'EXCUSED_ABSENCE',
        shiftDate: '2026-12-15',
        excusedMinutes: 120,
        absenceCategory: 'MEDICAL_CERTIFICATE',
      },
    ];

    const result = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '08:00')),
        punch('p2', sp('2026-12-15', '12:00')),
        punch('p3', sp('2026-12-15', '13:00')),
        punch('p4', sp('2026-12-15', '16:30')),
      ],
      adjustments,
    });

    expect(result.status).toBe('OK');
    expect(result.workedClockMinutes).toBe(450);
    expect(result.deficitMinutes).toBe(0);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.excusedMinutes).toBe(30);
    expect(result.flags).toContain('HAS_ADJUSTMENTS');
  });
});
