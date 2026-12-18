import { describe, expect, it } from 'vitest';
import { monthlyOnCall } from '@/domain/timesheet/monthly-on-call';

// A05-01 (sobreaviso): o fim de uma competência é exatamente o início da seguinte, mesmo que o
// fuso da filial mude entre os dois fechamentos. Sobreaviso de 60 min entre 03h e 04h UTC de
// 01/06/2026: meia-noite de São Paulo = 03h UTC; meia-noite de Campo Grande = 04h UTC.
const SP = 'America/Sao_Paulo';
const CG = 'America/Campo_Grande';
const shift = { id: 's', startsAtUtc: '2026-06-01T03:00:00Z', endsAtUtc: '2026-06-01T04:00:00Z' };

function close(zone: string, start: string, end: string, previousUntilUtc?: string) {
  return monthlyOnCall(zone, start, end, [shift], [], [], [], previousUntilUtc);
}

describe('limites de competência do sobreaviso (A05-01)', () => {
  for (const [mayZone, juneZone] of [[SP, CG], [CG, SP], [SP, SP], [CG, CG]] as const) {
    it(`maio em ${mayZone}, junho em ${juneZone}: total de 60 min`, () => {
      const may = close(mayZone, '2026-05-01', '2026-05-31');
      const june = close(juneZone, '2026-06-01', '2026-06-30', may.untilUtc);
      expect(june.fromUtc).toBe(may.untilUtc);
      expect(may.totalScheduledMinutes + june.totalScheduledMinutes).toBe(60);
    });
  }

  it('grava os limites UTC; sem competência anterior, o início vem do fuso', () => {
    const may = close(SP, '2026-05-01', '2026-05-31');
    expect(may.fromUtc).toBe('2026-05-01T03:00:00.000Z');
    expect(may.untilUtc).toBe('2026-06-01T03:00:00.000Z');
    expect(close(CG, '2026-06-01', '2026-06-30').fromUtc).toBe('2026-06-01T04:00:00.000Z');
  });

  it('recusa um limite anterior incoerente com a competência', () => {
    expect(() => close(SP, '2026-06-01', '2026-06-30', '2026-05-15T03:00:00.000Z')).toThrow();
  });
});
