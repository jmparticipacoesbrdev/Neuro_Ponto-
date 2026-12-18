import { describe, expect, it } from 'vitest';
import { contractualDuration, generateAej, type Employment } from '@/domain/fiscal/aej';
import { validateLayout } from '@/domain/fiscal/validate';
import type { WorkSchedule } from '@/domain/clt/types';

// A08-02: registro 04 do leiaute AEJ 002 (Portaria 671, anexo). "Caso o horário seja noturno,
// o campo durJornada deve ser informado considerando a redução da hora noturna."
const employer = {
  companyCnpj: '11222333000181',
  companyLegalName: 'Soluções Ltda',
  inpi: '5120221234567',
  developer: '11144477735',
  developerName: 'Desenvolvedor Teste',
  email: 'dev@example.test',
  start: '2026-12-01',
  end: '2026-12-31',
  generated: '2026-12-31T17:00:00-0300',
};

const base: WorkSchedule = {
  scheduleType: '5x2',
  entryTime: '08:00',
  exitTime: '17:00',
  dailyExpectedMinutes: 480,
  breakMinutes: 60,
  tolerancePerPunchMinutes: 5,
  toleranceDailyMinutes: 10,
  config: { breakStartTime: '12:00', breakEndTime: '13:00' },
};

describe('A08-02 — durJornada do registro 04', () => {
  it('jornada diurna: mantém a jornada contratual', () => {
    expect(contractualDuration(base)).toBe(480);
  });

  it('jornada noturna 22h–05h sem intervalo: 420 min de relógio + 60 de redução', () => {
    expect(
      contractualDuration({
        ...base,
        entryTime: '22:00',
        exitTime: '05:00',
        dailyExpectedMinutes: 420,
        breakMinutes: 0,
        config: {},
      }),
    ).toBe(480);
  });

  it('intervalo fixo dentro da noite e prorrogação após as 05h', () => {
    // 22–02 (240 noturnos) + 03–06 (120 noturnos + 60 de prorrogação) = 420 → +60.
    expect(
      contractualDuration({
        ...base,
        entryTime: '22:00',
        exitTime: '06:00',
        dailyExpectedMinutes: 420,
        breakMinutes: 60,
        config: { breakStartTime: '02:00', breakEndTime: '03:00' },
      }),
    ).toBe(480);
  });

  it('12x36 noturna, intervalo gozado (660) e indenizado (720), sem prorrogação', () => {
    const night12x36: WorkSchedule = {
      ...base,
      scheduleType: '12x36',
      entryTime: '19:00',
      exitTime: '07:00',
      dailyExpectedMinutes: 660,
      config: { anchorDate: '2026-12-01', breakMode: 'TAKEN' },
    };
    expect(contractualDuration(night12x36)).toBe(720);
    expect(
      contractualDuration({ ...night12x36, config: { ...night12x36.config, breakMode: 'INDEMNIFIED' } }),
    ).toBe(780);
  });

  it('intervalo flutuante não reduz além da jornada contratual', () => {
    // 23h–01h com 60 de intervalo flutuante: 60 min trabalhados, todos noturnos → +9.
    expect(
      contractualDuration({
        ...base,
        scheduleType: 'flexible',
        entryTime: '23:00',
        exitTime: '01:00',
        dailyExpectedMinutes: 60,
        breakMinutes: 60,
        config: {},
      }),
    ).toBe(69);
  });

  it('o arquivo usa a duração reduzida no registro 04', () => {
    const emp: Employment = {
      cpf: '11144477735',
      name: 'Noturno',
      schedule: { ...base, entryTime: '22:00', exitTime: '05:00', dailyExpectedMinutes: 420, breakMinutes: 0, config: {} },
      marks: [],
      events: [],
    };
    const text = generateAej(employer, [emp]).bytes.toString('latin1');
    expect(text).toContain('04|H1|480|2200|0500\r\n');
  });
});

describe('A08-02 — escala sem horário de referência', () => {
  it('falha com mensagem que identifica o vínculo', () => {
    const emp: Employment = {
      cpf: '11144477735',
      name: 'Flexível Sem Horário',
      schedule: { ...base, scheduleType: 'flexible', entryTime: null, exitTime: null, config: {} },
      marks: [],
      events: [],
    };
    expect(() => generateAej(employer, [emp])).toThrow(
      'Escala sem horário de referência para o AEJ (vínculo Flexível Sem Horário). Informe entrada e saída na escala.',
    );
  });
});

describe('A08-02 — registro 05 com vários intervalos e fusos', () => {
  it('numera os pares, marca o horário só na 1ª entrada e preserva o deslocamento de cada marcação', () => {
    const stamps = [
      '2026-12-15T08:00:00-0300',
      '2026-12-15T10:00:00-0300',
      '2026-12-15T10:15:00-0300',
      '2026-12-15T12:00:00-0300',
      '2026-12-15T12:00:00-0400',
      '2026-12-15T15:00:00-0400',
    ];
    const emp: Employment = {
      cpf: '11144477735',
      name: 'Vários Intervalos',
      schedule: base,
      marks: stamps.map((stamp, i) => ({
        stamp,
        type: i % 2 ? 'S' : 'E',
        pair: Math.floor(i / 2) + 1,
        source: i === 5 ? 'I' : 'O',
        reason: i === 5 ? 'Inclusão aprovada pelo RH' : undefined,
      })),
      events: [],
    };
    const file = generateAej(employer, [emp]);
    validateLayout('AEJ', file.bytes);
    const marks = file.bytes.toString('latin1').split('\r\n').filter((r) => r.startsWith('05|'));
    expect(marks).toEqual([
      '05|1|2026-12-15T08:00:00-0300|1|E|1|O|H1|',
      '05|1|2026-12-15T10:00:00-0300|1|S|1|O||',
      '05|1|2026-12-15T10:15:00-0300|1|E|2|O||',
      '05|1|2026-12-15T12:00:00-0300|1|S|2|O||',
      '05|1|2026-12-15T12:00:00-0400|1|E|3|O||',
      '05|1|2026-12-15T15:00:00-0400||S|3|I||Inclusão aprovada pelo RH',
    ]);
  });
});
