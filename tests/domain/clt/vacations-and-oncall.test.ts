import { describe, expect, it } from 'vitest';
import {
  calculateDay,
  calculateMonth,
  calculateOnCallStandby,
  computeEntitledVacationDays,
  computeVacationCycles,
  validateVacationRequest,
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
  return { id, punchedAtUtc: iso, punchType: null, geofenceStatus: 'INSIDE' };
}

describe('CLT Vacations — Art. 130, Art. 134 (§1º e §3º) e Art. 143 (§1º)', () => {
  it('computes entitled days proportionally to unjustified absences (Art. 130)', () => {
    expect(computeEntitledVacationDays(0)).toBe(30);
    expect(computeEntitledVacationDays(5)).toBe(30);
    expect(computeEntitledVacationDays(6)).toBe(24);
    expect(computeEntitledVacationDays(14)).toBe(24);
    expect(computeEntitledVacationDays(15)).toBe(18);
    expect(computeEntitledVacationDays(23)).toBe(18);
    expect(computeEntitledVacationDays(24)).toBe(12);
    expect(computeEntitledVacationDays(32)).toBe(12);
    expect(computeEntitledVacationDays(33)).toBe(0);
  });

  it('caps abono pecuniario at floor(entitledDays / 3) and flags Art. 143 §1º employer consent after 15-day deadline', () => {
    // 8 faltas injustificadas -> entitledDays = 24 -> max abono = floor(24/3) = 8 dias (NAO 10!)
    const overCap = validateVacationRequest({
      acquisitionStart: '2025-01-10',
      acquisitionEnd: '2026-01-09',
      requestDate: '2025-12-20',
      startDate: '2026-03-02', // segunda-feira
      endDate: '2026-03-16',   // 15 dias
      entitledDays: 24,
      abonoPecuniarioDays: 9,  // 9 > 8!
      existingRequests: [],
      schedule: schedule5x2,
      holidays: [],
    });
    expect(overCap.valid).toBe(false);
    expect(overCap.errorCode).toBe('ABONO_EXCEEDS_ONE_THIRD');

    // Dentro do teto (8 dias) e pedido ate 15 dias antes de 2026-01-09 (2025-12-25) -> nao exige aceite extra
    const timely = validateVacationRequest({
      acquisitionStart: '2025-01-10',
      acquisitionEnd: '2026-01-09',
      requestDate: '2025-12-20',
      startDate: '2026-03-02',
      endDate: '2026-03-17', // 16 dias + 8 abono = 24
      entitledDays: 24,
      abonoPecuniarioDays: 8,
      existingRequests: [],
      schedule: schedule5x2,
      holidays: [],
    });
    expect(timely.valid).toBe(true);
    expect(timely.abonoRequiresEmployerConsent).toBe(false);

    // Pedido apos 2025-12-25 (ex: 2026-01-05) -> valido porem depende de aceite da empresa
    const late = validateVacationRequest({
      acquisitionStart: '2025-01-10',
      acquisitionEnd: '2026-01-09',
      requestDate: '2026-01-05',
      startDate: '2026-03-02',
      endDate: '2026-03-17',
      entitledDays: 24,
      abonoPecuniarioDays: 8,
      existingRequests: [],
      schedule: schedule5x2,
      holidays: [],
    });
    expect(late.valid).toBe(true);
    expect(late.abonoRequiresEmployerConsent).toBe(true);
  });

  it('blocks starting vacation within 2 days before DSR or branch holiday (Art. 134 §3º)', () => {
    // 2026-12-17 e quinta-feira -> 2 dias antes do sabado (2026-12-19, DSR na 5x2) -> PROIBIDO
    const beforeDsr = validateVacationRequest({
      acquisitionStart: '2025-01-10',
      acquisitionEnd: '2026-01-09',
      requestDate: '2026-11-01',
      startDate: '2026-12-17',
      endDate: '2026-12-31',
      entitledDays: 30,
      abonoPecuniarioDays: 0,
      existingRequests: [],
      schedule: schedule5x2,
      holidays: [],
    });
    expect(beforeDsr.valid).toBe(false);
    expect(beforeDsr.errorCode).toBe('VACATION_START_BEFORE_REST_FORBIDDEN');

    // 2026-12-14 (segunda) com feriado municipal da filial na quarta 2026-12-16 -> 2 dias antes -> PROIBIDO
    const beforeBranchHoliday = validateVacationRequest({
      acquisitionStart: '2025-01-10',
      acquisitionEnd: '2026-01-09',
      requestDate: '2026-11-01',
      startDate: '2026-12-14',
      endDate: '2026-12-28',
      entitledDays: 30,
      abonoPecuniarioDays: 0,
      existingRequests: [],
      schedule: schedule5x2,
      holidays: ['2026-12-16'],
    });
    expect(beforeBranchHoliday.valid).toBe(false);
    expect(beforeBranchHoliday.errorCode).toBe('VACATION_START_BEFORE_REST_FORBIDDEN');
  });

  it('marks vacation days as VACATION and emits critical PUNCH_DURING_VACATION (not overtime) if employee punches', () => {
    const cleanVac = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [],
      isVacation: true,
    });
    expect(cleanVac.status).toBe('VACATION');
    expect(cleanVac.expectedMinutes).toBe(0);
    expect(cleanVac.deficitMinutes).toBe(0);
    expect(cleanVac.overtimeMinutes).toBe(0);

    const punchDuringVac = calculateDay({
      shiftDate: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      punches: [
        punch('p1', sp('2026-12-15', '09:00')),
        punch('p2', sp('2026-12-15', '12:00')),
      ],
      isVacation: true,
    });
    expect(punchDuringVac.status).toBe('VACATION');
    expect(punchDuringVac.workedClockMinutes).toBe(180);
    expect(punchDuringVac.overtimeMinutes).toBe(0); // NAO vira hora extra comum!
    expect(punchDuringVac.flags).toContain('PUNCH_DURING_VACATION');

    const month = calculateMonth({
      referenceMonth: '2026-12',
      periodStart: '2026-12-15',
      periodEnd: '2026-12-15',
      timeZone: TZ,
      schedule: schedule5x2,
      holidays: [],
      vacationDates: ['2026-12-15'],
      punches: [
        punch('p1', sp('2026-12-15', '09:00')),
        punch('p2', sp('2026-12-15', '12:00')),
      ],
    });
    expect(month.totals.overtime50Minutes).toBe(0);
    expect(month.totals.overtime100Minutes).toBe(0);
    expect(month.days[0]!.flags).toContain('PUNCH_DURING_VACATION');

    const cycles = computeVacationCycles('2024-01-10', '2026-12-15');
    expect(cycles.length).toBeGreaterThanOrEqual(2);
    expect(cycles[0]).toMatchObject({
      acquisitionStart: '2024-01-10',
      acquisitionEnd: '2025-01-09',
      concessionLimit: '2026-01-09',
    });
  });
});

describe('CLT On-Call Standby (Art. 244 §2º) & Interjornada (Art. 66)', () => {
  it('pays 1/3 on night standby WITHOUT night premium, while night activation gets reduced night hour + flags Art. 66 interjornada violation', () => {
    // Expediente normal dia 15: 08:00-17:00
    // Sobreaviso: 20:00 dia 15 -> 06:00 dia 16 (600 min <= 24h)
    // Acionamento efetivo: 01:00-03:00 dia 16 (120 min dentro da janela noturna 22h-05h)
    // Expediente normal dia 16: 08:00-17:00
    // Espera pura = 600 - 120 = 480 min (1/3 = 160 min, SEM adicional noturno na espera)
    // Acionamento noturno = 120 min + reducao ficta Math.round(120/7) = 17 min
    // Interjornada: 17:00->01:00 (480 min) e 03:00->08:00 (300 min) -> maior descanso continuo = 480 min < 660 min (11h) -> deficit 180 min!
    const res = calculateOnCallStandby({
      timeZone: TZ,
      shifts: [
        {
          id: 'oc-1',
          startsAtUtc: sp('2026-12-15', '20:00'),
          endsAtUtc: sp('2026-12-16', '06:00'),
        },
      ],
      workedIntervals: [
        { startUtc: sp('2026-12-15', '08:00'), endUtc: sp('2026-12-15', '17:00') },
        { startUtc: sp('2026-12-16', '01:00'), endUtc: sp('2026-12-16', '03:00') },
        { startUtc: sp('2026-12-16', '08:00'), endUtc: sp('2026-12-16', '17:00') },
      ],
    });

    expect(res.totalScheduledMinutes).toBe(600);
    expect(res.activatedWorkedMinutes).toBe(120);
    expect(res.standbyMinutes).toBe(480);
    expect(res.standbyEquivalentPayMinutes).toBe(160); // 480 / 3, sem adicional noturno!
    expect(res.activatedNightClockMinutes).toBe(120);
    expect(res.activatedNightReductionMinutes).toBe(17);
    expect(res.interjornadaViolated).toBe(true);
    expect(res.interjornadaDeficitMinutes).toBe(180);
    expect(res.flags).toContain('INTERJORNADA_VIOLATION');
  });

  it('computes pure night standby with zero night reduction when there is no activation', () => {
    const res = calculateOnCallStandby({
      timeZone: TZ,
      shifts: [
        {
          id: 'oc-2',
          startsAtUtc: sp('2026-12-15', '22:00'),
          endsAtUtc: sp('2026-12-16', '05:00'),
        },
      ],
      workedIntervals: [
        { startUtc: sp('2026-12-15', '08:00'), endUtc: sp('2026-12-15', '17:00') },
        { startUtc: sp('2026-12-16', '08:00'), endUtc: sp('2026-12-16', '17:00') },
      ],
    });

    expect(res.standbyMinutes).toBe(420);
    expect(res.standbyEquivalentPayMinutes).toBe(140);
    expect(res.activatedWorkedMinutes).toBe(0);
    expect(res.activatedNightClockMinutes).toBe(0);
    expect(res.activatedNightReductionMinutes).toBe(0);
    expect(res.interjornadaViolated).toBe(false);
    expect(res.interjornadaDeficitMinutes).toBe(0);
  });
});
