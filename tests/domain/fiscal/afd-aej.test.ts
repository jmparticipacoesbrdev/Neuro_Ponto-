import { describe, expect, it } from 'vitest';
import { generateAfdRepP } from '@/domain/fiscal/afd';
import { generateAej } from '@/domain/fiscal/aej';

describe('Portaria MTE 671/2021 — AFD (REP-P) & AEJ exporters', () => {
  it('generates CRLF positional AFD (REP-P) with header (1), markings (7) and trailer (9)', () => {
    const result = generateAfdRepP({
      companyCnpj: '11222333000181',
      companyLegalName: 'Neuro Tech Solucoes Ltda',
      repPIdentifier: '99999999999999999',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      generatedAtUtc: '2026-12-31T20:00:00Z',
      timeZone: 'America/Sao_Paulo',
      punches: [
        {
          nsr: 1,
          punchedAtUtc: '2026-12-15T11:00:00Z',
          employeeCpf: '11144477735',
          source: 'WEB',
          integrityHash: 'a'.repeat(64),
        },
        {
          nsr: 2,
          punchedAtUtc: '2026-12-15T20:00:00Z',
          employeeCpf: '11144477735',
          source: 'MOBILE',
          integrityHash: 'b'.repeat(64),
        },
      ],
    });

    expect(result.content.includes('\r\n')).toBe(true);
    const lines = result.content.trimEnd().split('\r\n');
    expect(lines).toHaveLength(4); // Header (1) + 2 markings (7) + Trailer (9)

    // Registro 1: 0000000001 + tipo 1 (CNPJ) + CNPJ(14) ...
    expect(lines[0]!.startsWith('0000000001111222333000181')).toBe(true);
    // Registro 7: NSR(9) + '7' + timestamp ISO-8601 com offset (-0300) + CPF(12) + ... + SHA256(64)
    expect(lines[1]!.startsWith('00000000172026-12-15T08:00:00-0300011144477735')).toBe(true);
    expect(lines[1]!.endsWith('a'.repeat(64))).toBe(true);
    expect(lines[2]!.startsWith('00000000272026-12-15T17:00:00-0300011144477735')).toBe(true);
    // Registro 9: Trailer 999999999...9
    expect(lines[3]!.startsWith('999999999')).toBe(true);
    expect(lines[3]!.endsWith('9')).toBe(true);

    expect(result.recordCount).toBe(2);
    expect(result.fileSha256).toHaveLength(64);
  });

  it('generates pipe-delimited AEJ (Portaria 671) with records 01, 02, 03, 04, 05 (O/I/D), 07, 08 and 99', () => {
    const result = generateAej({
      companyCnpj: '11222333000181',
      companyLegalName: 'Neuro Tech Solucoes Ltda',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      generatedAtUtc: '2026-12-31T20:00:00Z',
      timeZone: 'America/Sao_Paulo',
      repPIdentifier: '99999999999999999',
      schedules: [
        {
          code: 'SCH1',
          entryTime: '08:00',
          exitTime: '17:00',
          dailyExpectedMinutes: 480,
          breakMinutes: 60,
        },
      ],
      employees: [
        {
          id: 'emp-1',
          cpf: '11144477735',
          fullName: 'Joao Silva',
          scheduleCode: 'SCH1',
          bankBalanceMinutes: 60,
        },
      ],
      markings: [
        {
          employeeId: 'emp-1',
          timestampUtc: '2026-12-15T11:00:00Z',
          origin: 'O',
          reason: null,
        },
        {
          employeeId: 'emp-1',
          timestampUtc: '2026-12-15T12:05:00Z',
          origin: 'D',
          reason: 'Batida duplicada acidental',
        },
        {
          employeeId: 'emp-1',
          timestampUtc: '2026-12-15T20:00:00Z',
          origin: 'I',
          reason: 'Esquecimento de saida aprovado pelo RH',
        },
      ],
      absences: [
        {
          employeeId: 'emp-1',
          date: '2026-12-16',
          type: 'VACATION',
          minutes: 480,
        },
      ],
    });

    const lines = result.content.trimEnd().split('\r\n');
    expect(lines[0]!.startsWith('01|1|11222333000181|')).toBe(true);
    expect(lines.some((l) => l.startsWith('02|1|3|99999999999999999'))).toBe(true);
    expect(lines.some((l) => l.startsWith('03|1|11144477735|Joao Silva'))).toBe(true);
    expect(lines.some((l) => l.startsWith('04|SCH1|'))).toBe(true);
    expect(lines.filter((l) => l.startsWith('05|'))).toHaveLength(3);
    expect(lines.some((l) => l.includes('|D|Batida duplicada acidental'))).toBe(true);
    expect(lines.some((l) => l.includes('|I|Esquecimento de saida aprovado pelo RH'))).toBe(true);
    expect(lines.some((l) => l.startsWith('07|1|VACATION|2026-12-16|480'))).toBe(true);
    expect(lines.some((l) => l.startsWith('08|Neuro Ponto PTRP|'))).toBe(true);
    expect(lines[lines.length - 1]!.startsWith('99|')).toBe(true);
    expect(result.fileSha256).toHaveLength(64);
  });
});
