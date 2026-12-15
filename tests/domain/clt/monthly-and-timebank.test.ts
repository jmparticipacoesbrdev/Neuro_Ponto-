import { describe, expect, it } from 'vitest';
import {
  calculateMonth,
  evaluateTimeBankMonth,
  reconstructOpenCreditLots,
  type ApprovedAdjustment,
  type PunchEvent,
  type TimeBankLedgerEntry,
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

describe('CLT calculateMonth — holidays, HE 50% vs HE 100% and monthly aggregation', () => {
  it('separates weekday overtime (HE 50%) from holiday/rest-day work (HE 100%) and respects holidays as DAY_OFF', () => {
    // Periodo curto de 4 dias:
    // 2026-12-14 (Seg - util): trabalhou 08:00-12:00 / 13:00-18:00 = 540 min -> +60 min HE 50%
    // 2026-12-15 (Ter - FERIADO): trabalhou 09:00-13:00 = 240 min -> WORK_ON_REST_DAY -> +240 min HE 100%
    // 2026-12-16 (Qua - FERIADO): sem batidas -> DAY_OFF, 0 deficit
    // 2026-12-17 (Qui - util): abono integral aprovado -> EXCUSED, 0 deficit
    const adjustments: ApprovedAdjustment[] = [
      {
        id: 'adj-exc-17',
        adjustmentType: 'EXCUSED_ABSENCE',
        shiftDate: '2026-12-17',
        excusedMinutes: null,
        absenceCategory: 'MEDICAL_CERTIFICATE',
      },
    ];

    const result = calculateMonth({
      referenceMonth: '2026-12',
      periodStart: '2026-12-14',
      periodEnd: '2026-12-17',
      timeZone: TZ,
      schedule: schedule5x2,
      holidays: ['2026-12-15', '2026-12-16'],
      punches: [
        punch('p1', sp('2026-12-14', '08:00')),
        punch('p2', sp('2026-12-14', '12:00')),
        punch('p3', sp('2026-12-14', '13:00')),
        punch('p4', sp('2026-12-14', '18:00')),
        punch('p5', sp('2026-12-15', '09:00')),
        punch('p6', sp('2026-12-15', '13:00')),
      ],
      adjustments,
    });

    expect(result.days).toHaveLength(4);
    expect(result.days[0]!.overtimeMinutes).toBe(60);
    expect(result.days[1]!.flags).toContain('WORK_ON_REST_DAY');
    expect(result.days[2]!.status).toBe('DAY_OFF');
    expect(result.days[3]!.status).toBe('EXCUSED');

    expect(result.totals.workedClockMinutes).toBe(780);
    expect(result.totals.expectedMinutes).toBe(960); // Seg + Qui (2 dias uteis)
    expect(result.totals.overtime50Minutes).toBe(60);
    expect(result.totals.overtime100Minutes).toBe(240);
    expect(result.totals.deficitMinutes).toBe(0);
    expect(result.totals.excusedMinutes).toBe(480);
  });
});

describe('Time Bank FIFO Engine (CLT Art. 59 §5º)', () => {
  it('sends everything to payroll when policy is NONE', () => {
    const res = evaluateTimeBankMonth({
      policy: 'NONE',
      referenceMonth: '2026-12',
      periodEnd: '2026-12-31',
      overtime50Minutes: 90,
      overtime100Minutes: 120,
      deficitMinutes: 30,
      historicalEntries: [],
    });

    expect(res.newLedgerEntries).toEqual([]);
    expect(res.payrollOvertime50Minutes).toBe(90);
    expect(res.payrollOvertime100Minutes).toBe(120);
    expect(res.payrollDeficitMinutes).toBe(30);
    expect(res.closingBalanceMinutes).toBe(0);
  });

  it('applies FIFO debit against oldest credits, expires remaining overdue credit to payroll, and keeps HE 100% strictly in payroll', () => {
    const historicalEntries: TimeBankLedgerEntry[] = [
      {
        id: 'lot-a',
        entryType: 'CREDIT',
        minutes: 120,
        referenceMonth: '2026-06',
        expiresAt: '2026-12-15',
        createdAt: '2026-06-30T23:00:00Z',
      },
      {
        id: 'lot-b',
        entryType: 'CREDIT',
        minutes: 180,
        referenceMonth: '2026-09',
        expiresAt: '2027-03-31',
        createdAt: '2026-09-30T23:00:00Z',
      },
    ];

    const res = evaluateTimeBankMonth({
      policy: 'BANK_6M',
      referenceMonth: '2026-12',
      periodEnd: '2026-12-31',
      overtime50Minutes: 60,
      overtime100Minutes: 240,
      deficitMinutes: 80,
      historicalEntries,
    });

    // FIFO:
    // 1. Debito 80m abate do lote mais antigo (lot-a: 120 -> 40 restantes)
    // 2. Lot-a venceu em 2026-12-15 <= 2026-12-31 -> 40m viram EXPIRATION_PAYOUT (-40) + payrollOvertime50Minutes = 40
    // 3. HE 50% (60m) vira CREDIT (+60, expires_at = 2027-06-30)
    // 4. HE 100% (240m) vai direto para payrollOvertime100Minutes (NUNCA entra no banco)
    expect(res.openingBalanceMinutes).toBe(300);
    expect(res.payrollOvertime100Minutes).toBe(240);
    expect(res.payrollOvertime50Minutes).toBe(40);
    expect(res.payrollDeficitMinutes).toBe(0);
    expect(res.closingBalanceMinutes).toBe(240); // 180 (lot-b) + 60 (novo)

    expect(res.newLedgerEntries).toEqual([
      expect.objectContaining({ entryType: 'DEBIT', minutes: -80, expiresAt: null }),
      expect.objectContaining({ entryType: 'EXPIRATION_PAYOUT', minutes: -40, expiresAt: null }),
      expect.objectContaining({ entryType: 'CREDIT', minutes: 60, expiresAt: '2027-06-30' }),
    ]);

    expect(res.openLots).toEqual([
      expect.objectContaining({ referenceMonth: '2026-09', remainingMinutes: 180, expiresAt: '2027-03-31' }),
      expect.objectContaining({ referenceMonth: '2026-12', remainingMinutes: 60, expiresAt: '2027-06-30' }),
    ]);
  });

  it('uses 12-month expiration for BANK_12M and reconstructs open lots accurately after past debits', () => {
    const history: TimeBankLedgerEntry[] = [
      {
        id: 'c1',
        entryType: 'CREDIT',
        minutes: 100,
        referenceMonth: '2026-01',
        expiresAt: '2027-01-31',
        createdAt: '2026-01-31T23:00:00Z',
      },
      {
        id: 'd1',
        entryType: 'DEBIT',
        minutes: -40,
        referenceMonth: '2026-02',
        expiresAt: null,
        createdAt: '2026-02-28T23:00:00Z',
      },
    ];

    const openLots = reconstructOpenCreditLots(history);
    expect(openLots).toHaveLength(1);
    expect(openLots[0]!.remainingMinutes).toBe(60);

    const res = evaluateTimeBankMonth({
      policy: 'BANK_12M',
      referenceMonth: '2026-12',
      periodEnd: '2026-12-31',
      overtime50Minutes: 50,
      overtime100Minutes: 0,
      deficitMinutes: 0,
      historicalEntries: history,
    });

    expect(res.closingBalanceMinutes).toBe(110);
    expect(res.newLedgerEntries).toEqual([
      expect.objectContaining({ entryType: 'CREDIT', minutes: 50, expiresAt: '2027-12-31' }),
    ]);
  });
});
