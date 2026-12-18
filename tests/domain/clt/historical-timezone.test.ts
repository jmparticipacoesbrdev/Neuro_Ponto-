import { describe, expect, it } from 'vitest';
import { calculateDay, calculateMonth, type PunchEvent, type WorkSchedule } from '@/domain/clt';

// A05-01: a hora local de cada batida usa o fuso CAPTURADO no registro, não o fuso
// atual da filial. Cenário da auditoria: entrada 03:10 UTC e saída 03:50 UTC de
// 01/06/2026, gravadas em São Paulo; a filial passa depois a Campo Grande (-1h).
const SAO_PAULO = 'America/Sao_Paulo';
const CAMPO_GRANDE = 'America/Campo_Grande';

const schedule: WorkSchedule = {
  scheduleType: '5x2',
  dailyExpectedMinutes: 480,
  breakMinutes: 60,
  entryTime: '08:00',
  exitTime: '17:00',
  tolerancePerPunchMinutes: 5,
  toleranceDailyMinutes: 10,
  config: { workDays: [1, 2, 3, 4, 5], minIntrajornadaMinutes: 60, nightExtensionEnabled: true },
};

function punch(id: string, iso: string, timeZone?: string): PunchEvent {
  return { id, punchedAtUtc: iso, punchType: null, geofenceStatus: 'INSIDE', ...(timeZone ? { timeZone } : {}) };
}

const captured = [
  punch('in', '2026-06-01T03:10:00.000Z', SAO_PAULO),
  punch('out', '2026-06-01T03:50:00.000Z', SAO_PAULO),
];

function stripZone(p: PunchEvent): PunchEvent {
  const copy = { ...p };
  delete copy.timeZone;
  return copy;
}

describe('fuso histórico por batida (A05-01)', () => {
  it('a batida pertence ao dia local do fuso capturado, mesmo com a filial agora em outro fuso', () => {
    const june1 = calculateDay({ shiftDate: '2026-06-01', timeZone: CAMPO_GRANDE, schedule, punches: captured });
    expect(june1.pairs).toHaveLength(1);
    expect(june1.pairs[0]).toMatchObject({ entryMinute: 10, exitMinute: 50, durationMinutes: 40 });
    expect(june1.workedClockMinutes).toBe(40);

    const may31 = calculateDay({ shiftDate: '2026-05-31', timeZone: CAMPO_GRANDE, schedule, punches: captured });
    expect(may31.pairs).toHaveLength(0);
  });

  it('a competência não muda: junho recebe os 40 minutos e maio fica sem trabalho', () => {
    const month = (referenceMonth: string, periodStart: string, periodEnd: string) =>
      calculateMonth({ referenceMonth, periodStart, periodEnd, timeZone: CAMPO_GRANDE, schedule, holidays: [], punches: captured });
    expect(month('2026-05', '2026-05-01', '2026-05-31').totals.workedClockMinutes).toBe(0);
    expect(month('2026-06', '2026-06-01', '2026-06-30').totals.workedClockMinutes).toBe(40);
  });

  it('o resultado com fuso capturado é idêntico ao cálculo original em São Paulo', () => {
    const original = calculateMonth({
      referenceMonth: '2026-06', periodStart: '2026-06-01', periodEnd: '2026-06-30',
      timeZone: SAO_PAULO, schedule, holidays: [], punches: captured.map(stripZone),
    });
    const afterChange = calculateMonth({
      referenceMonth: '2026-06', periodStart: '2026-06-01', periodEnd: '2026-06-30',
      timeZone: CAMPO_GRANDE, schedule, holidays: [], punches: captured,
    });
    expect(afterChange.totals).toEqual(original.totals);
  });

  it('sem fuso capturado, mantém o comportamento anterior (fuso informado ao cálculo)', () => {
    const legacy = captured.map(stripZone);
    const june1 = calculateDay({ shiftDate: '2026-06-01', timeZone: CAMPO_GRANDE, schedule, punches: legacy });
    expect(june1.pairs).toHaveLength(0);
    const may31 = calculateDay({ shiftDate: '2026-05-31', timeZone: CAMPO_GRANDE, schedule, punches: legacy });
    expect(may31.pairs[0]).toMatchObject({ entryMinute: 1390, exitMinute: 1430 });
  });

  it('batidas de fusos diferentes no mesmo mês são convertidas cada uma pelo seu fuso', () => {
    const punches = [
      ...captured,
      punch('in2', '2026-06-02T12:00:00.000Z', CAMPO_GRANDE), // 08:00 em Campo Grande
      punch('out2', '2026-06-02T21:00:00.000Z', CAMPO_GRANDE), // 17:00 em Campo Grande
    ];
    const day2 = calculateDay({ shiftDate: '2026-06-02', timeZone: SAO_PAULO, schedule, punches });
    expect(day2.pairs[0]).toMatchObject({ entryMinute: 480, exitMinute: 1020 });
  });
});

// A05-01 (continuação): entrada e saída gravadas em fusos diferentes. Toda medida de
// tempo vem do instante UTC; o horário civil só decide o dia do turno e a apresentação.
describe('pares com batidas em fusos diferentes (A05-01)', () => {
  const RIO_BRANCO = 'America/Rio_Branco';
  // 01/06/2026 é segunda-feira (dia útil da escala 5x2).

  it('São Paulo → Campo Grande: 120 min reais contam 120 (não 60)', () => {
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [punch('in', '2026-06-01T11:00:00.000Z', SAO_PAULO), punch('out', '2026-06-01T13:00:00.000Z', CAMPO_GRANDE)],
    });
    // horário civil de cada batida preservado para apresentação
    expect(day.pairs[0]).toMatchObject({ entryMinute: 480, exitMinute: 540, durationMinutes: 120 });
    expect(day.workedClockMinutes).toBe(120);
  });

  it('Campo Grande → São Paulo: 120 min reais contam 120 (não 180)', () => {
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [punch('in', '2026-06-01T12:00:00.000Z', CAMPO_GRANDE), punch('out', '2026-06-01T14:00:00.000Z', SAO_PAULO)],
    });
    expect(day.pairs[0]).toMatchObject({ entryMinute: 480, exitMinute: 660, durationMinutes: 120 });
    expect(day.workedClockMinutes).toBe(120);
  });

  it('o intervalo intrajornada entre pares de fusos diferentes é o tempo real', () => {
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [
        punch('in1', '2026-06-01T11:00:00.000Z', SAO_PAULO), // 08:00 SP
        punch('out1', '2026-06-01T15:00:00.000Z', SAO_PAULO), // 12:00 SP
        punch('in2', '2026-06-01T16:00:00.000Z', CAMPO_GRANDE), // 12:00 CG (60 min depois)
        punch('out2', '2026-06-01T20:00:00.000Z', CAMPO_GRANDE), // 16:00 CG
      ],
    });
    expect(day.workedClockMinutes).toBe(480);
    expect(day.breakTakenMinutes).toBe(60);
  });

  it('adicional noturno de um par que atravessa fusos usa o horário civil da entrada', () => {
    // Entrada 21:00 SP (00:00Z de 02/06); saída 120 min depois, 22:00 em Campo Grande.
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [punch('in', '2026-06-02T00:00:00.000Z', SAO_PAULO), punch('out', '2026-06-02T02:00:00.000Z', CAMPO_GRANDE)],
    });
    expect(day.pairs[0]!.durationMinutes).toBe(120);
    expect(day.nightClockMinutes).toBe(60);
  });

  it('a janela de 16 h do turno é medida em tempo real, não pelo horário local de outro fuso', () => {
    // Entrada 08:00 SP; batida 16h30 depois (03:30Z de 02/06), gravada em Rio Branco às 22:30 de 01/06.
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [punch('in', '2026-06-01T11:00:00.000Z', SAO_PAULO), punch('late', '2026-06-02T03:30:00.000Z', RIO_BRANCO)],
    });
    expect(day.pairs).toHaveLength(0);
    expect(day.unpairedPunchIds).toEqual(['in']);
  });

  it('o fechamento mensal soma o tempo real dos pares mistos', () => {
    const month = calculateMonth({
      referenceMonth: '2026-06', periodStart: '2026-06-01', periodEnd: '2026-06-30',
      timeZone: SAO_PAULO, schedule, holidays: [],
      punches: [
        punch('a-in', '2026-06-01T11:00:00.000Z', SAO_PAULO), punch('a-out', '2026-06-01T13:00:00.000Z', CAMPO_GRANDE),
        // mesmo sentido nos dois dias: os erros de ±60 não se anulam
        punch('b-in', '2026-06-02T11:00:00.000Z', SAO_PAULO), punch('b-out', '2026-06-02T13:00:00.000Z', CAMPO_GRANDE),
      ],
    });
    expect(month.totals.workedClockMinutes).toBe(240);
  });

  it('com o mesmo fuso, a duração continua igual à diferença dos horários locais', () => {
    const day = calculateDay({
      shiftDate: '2026-06-01', timeZone: SAO_PAULO, schedule,
      punches: [punch('in', '2026-06-01T11:00:59.000Z', SAO_PAULO), punch('out', '2026-06-01T13:00:01.000Z', SAO_PAULO)],
    });
    expect(day.pairs[0]).toMatchObject({ entryMinute: 480, exitMinute: 600, durationMinutes: 120 });
  });
});

describe('inclusão manual com fuso congelado (A08-02, D3)', () => {
  const inclusion = (timeZone?: string) => ({
    id: 'inc',
    adjustmentType: 'INCLUDE_PUNCH' as const,
    shiftDate: '2026-06-01',
    requestedPunchedAtUtc: '2026-06-01T03:50:00.000Z',
    requestedPunchType: null,
    ...(timeZone ? { timeZone } : {}),
  });

  it('a inclusão usa o fuso congelado na aprovação, não o fuso atual da filial', () => {
    const june1 = calculateDay({
      shiftDate: '2026-06-01', timeZone: CAMPO_GRANDE, schedule,
      punches: [captured[0]!], adjustments: [inclusion(SAO_PAULO)],
    });
    expect(june1.pairs).toEqual([
      expect.objectContaining({ entryPunchId: 'in', exitPunchId: 'adj:inc', entryMinute: 10, exitMinute: 50, durationMinutes: 40 }),
    ]);
    expect(june1.unpairedPunchIds).toEqual([]);
  });

  it('inclusão antiga, sem fuso congelado, mantém o fuso informado ao cálculo', () => {
    const june1 = calculateDay({
      shiftDate: '2026-06-01', timeZone: CAMPO_GRANDE, schedule,
      punches: [captured[0]!], adjustments: [inclusion()],
    });
    // Sem o fuso congelado, a saída é lida no fuso atual (23:50 de 31/05 em Campo Grande).
    expect(june1.pairs).toEqual([
      expect.objectContaining({ exitPunchId: 'adj:inc', entryMinute: 10, exitMinute: -10, durationMinutes: 40 }),
    ]);
  });
});
