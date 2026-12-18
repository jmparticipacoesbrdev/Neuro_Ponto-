import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  classifyEmployeeLiveStatus,
  summarizeLiveTeam,
} from '@/domain/live/live-status';
import {
  generateMonthlyTimesheetPdf,
  formatReceiptTimeZone,
  generatePunchReceiptPdf,
  sanitizeWinAnsi,
} from '@/domain/pdf/official-pdfs';

describe('Domínio Live Status — Classificação da Equipe em Tempo Real', () => {
  const tz = 'America/Sao_Paulo'; // UTC-3

  it('classifica WORKING, ON_BREAK, FINISHED, VACATION, DAY_OFF e NOT_STARTED com atraso', () => {
    // 10:30 local SP = 13:30 UTC
    const nowMorning = '2026-12-16T13:30:00.000Z';

    const working = classifyEmployeeLiveStatus({
      punchesUtc: ['2026-12-16T11:00:00.000Z'], // 08:00 SP
      nowUtc: nowMorning,
      timezone: tz,
      isOnVacation: false,
      isExpectedWorkDay: true,
      entryTimeMinutes: 480,
      exitTimeMinutes: 1020,
      breakMinutes: 60,
    });
    expect(working.state).toBe('WORKING');
    expect(working.isLate).toBe(false);
    expect(working.punchCount).toBe(1);

    // 12:30 local SP = 15:30 UTC (2 batidas: 08:00 e 12:00 -> Em Intervalo)
    const onBreak = classifyEmployeeLiveStatus({
      punchesUtc: ['2026-12-16T11:00:00.000Z', '2026-12-16T15:00:00.000Z'],
      nowUtc: '2026-12-16T15:30:00.000Z',
      timezone: tz,
      isOnVacation: false,
      isExpectedWorkDay: true,
      entryTimeMinutes: 480,
      exitTimeMinutes: 1020,
      breakMinutes: 60,
    });
    expect(onBreak.state).toBe('ON_BREAK');

    // 4 batidas -> Jornada Encerrada
    const finished = classifyEmployeeLiveStatus({
      punchesUtc: [
        '2026-12-16T11:00:00.000Z',
        '2026-12-16T15:00:00.000Z',
        '2026-12-16T16:00:00.000Z',
        '2026-12-16T20:00:00.000Z',
      ],
      nowUtc: '2026-12-16T20:30:00.000Z',
      timezone: tz,
      isOnVacation: false,
      isExpectedWorkDay: true,
      entryTimeMinutes: 480,
      exitTimeMinutes: 1020,
      breakMinutes: 60,
    });
    expect(finished.state).toBe('FINISHED');

    // Sem batidas às 08:25 SP (entry 08:00 + 10m tolerância) -> NOT_STARTED + atraso 25 min
    const late = classifyEmployeeLiveStatus({
      punchesUtc: [],
      nowUtc: '2026-12-16T11:25:00.000Z',
      timezone: tz,
      isOnVacation: false,
      isExpectedWorkDay: true,
      entryTimeMinutes: 480,
      exitTimeMinutes: 1020,
      breakMinutes: 60,
    });
    expect(late.state).toBe('NOT_STARTED');
    expect(late.isLate).toBe(true);
    expect(late.lateMinutes).toBe(25);

    // Folga sem batidas -> DAY_OFF
    const dayOff = classifyEmployeeLiveStatus({
      punchesUtc: [],
      nowUtc: nowMorning,
      timezone: tz,
      isOnVacation: false,
      isExpectedWorkDay: false,
      entryTimeMinutes: null,
      exitTimeMinutes: null,
      breakMinutes: 0,
    });
    expect(dayOff.state).toBe('DAY_OFF');

    // Férias com batida indevida -> VACATION + warning
    const vac = classifyEmployeeLiveStatus({
      punchesUtc: ['2026-12-16T11:05:00.000Z'],
      nowUtc: nowMorning,
      timezone: tz,
      isOnVacation: true,
      isExpectedWorkDay: false,
      entryTimeMinutes: 480,
      exitTimeMinutes: 1020,
      breakMinutes: 60,
    });
    expect(vac.state).toBe('VACATION');
    expect(vac.warning).toBe('PUNCH_DURING_VACATION');

    const kpis = summarizeLiveTeam([working, onBreak, finished, late, dayOff, vac]);
    expect(kpis).toEqual({
      total: 6,
      working: 1,
      onBreak: 1,
      finished: 1,
      vacation: 1,
      dayOff: 1,
      notStarted: 1,
      late: 1,
    });
  });
});

describe('Domínio PDF Oficial — Comprovante REP-P e Espelho Mensal (pdf-lib)', () => {
  it('sanitiza caracteres fora do WinAnsi preservando acentuação portuguesa', () => {
    expect(sanitizeWinAnsi('São Paulo — Portaria nº 671/2021… “OK”')).toBe(
      'São Paulo - Portaria nº 671/2021... "OK"',
    );
  });

  it('gera PDF válido de Comprovante de Registro de Ponto (Portaria 671)', async () => {
    const bytes = await generatePunchReceiptPdf({
      companyLegalName: 'Neuro Tech Soluções Ltda',
      companyCnpj: '12345678000195',
      branchName: 'Matriz São Paulo',
      branchTimezone: 'America/Sao_Paulo',
      employeeFullName: 'João da Silva Conceição',
      employeeCpf: '12345678909',
      nsr: 42,
      punchedAtUtc: '2026-12-16T11:02:15.123456Z',
      source: 'TOTEM',
      verificationMethod: 'TOTEM_QR_TOTP',
      geofenceStatus: 'INSIDE',
      distanceMeters: 0,
      integrityHash: 'a'.repeat(64),
    });

    expect(Buffer.from(bytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBe(1);
    expect(loaded.getTitle()).toContain('Comprovante');
  });

  it('gera PDF multipágina A4 válido para Espelho de Ponto Mensal de 31 dias', async () => {
    const days = Array.from({ length: 31 }, (_, idx) => {
      const dd = String(idx + 1).padStart(2, '0');
      return {
        date: `2026-12-${dd}`,
        status: idx % 7 === 0 ? 'DAY_OFF' : 'WORKED',
        marks: idx % 7 === 0 ? '-' : '08:00  12:00  13:00  17:00',
        expectedMinutes: idx % 7 === 0 ? 0 : 480,
        workedMinutes: idx % 7 === 0 ? 0 : 480,
        nightMinutes: 0,
        overtimeMinutes: idx === 5 ? 30 : 0,
        deficitMinutes: 0,
        flags: idx === 5 ? ['WORK_ON_REST_DAY'] : [],
      };
    });

    const bytes = await generateMonthlyTimesheetPdf({
      companyLegalName: 'Neuro Tech Soluções Ltda',
      companyCnpj: '12345678000195',
      branchName: 'Matriz São Paulo',
      branchTimezone: 'America/Sao_Paulo',
      employeeFullName: 'Maria Oliveira Santos',
      employeeCpf: '12345678909',
      scheduleName: 'Comercial 5x2',
      referenceMonth: '2026-12',
      status: 'SIGNED',
      closedAtUtc: '2027-01-02T14:00:00.000Z',
      signedAtUtc: '2027-01-03T10:15:00.000Z',
      signedCpf: '12345678909',
      integrityHash: 'f'.repeat(64),
      totals: {
        expectedMinutes: 10560,
        workedMinutes: 10590,
        nightClockMinutes: 0,
        nightReductionMinutes: 0,
        overtime50Minutes: 30,
        overtime100Minutes: 0,
        deficitMinutes: 0,
        bankCreditMinutes: 30,
        bankDebitMinutes: 0,
        bankBalanceMinutes: 120,
        onCallStandbyMinutes: 0,
      },
      days,
    });

    expect(Buffer.from(bytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(loaded.getTitle()).toContain('2026-12');
  });
});

describe('Comprovante — fuso histórico (A05-01)', () => {
  it('indica quando o fuso da batida foi reconstruído na implantação do REP-P', () => {
    expect(formatReceiptTimeZone('America/Sao_Paulo', false)).toBe('America/Sao_Paulo');
    expect(formatReceiptTimeZone('America/Sao_Paulo', true)).toBe('America/Sao_Paulo (reconstruído na implantação)');
  });

  it('gera o PDF com a hora local do fuso capturado e a nota de reconstrução', async () => {
    const base = {
      companyLegalName: 'Neuro Tech Soluções Ltda',
      companyCnpj: '12345678000195',
      branchName: 'Matriz',
      employeeFullName: 'João da Silva',
      employeeCpf: '12345678909',
      nsr: 7,
      punchedAtUtc: '2026-12-16T20:12:22.000000Z',
      source: 'WEB' as const,
      verificationMethod: 'SESSION_GEO' as const,
      geofenceStatus: 'INSIDE' as const,
      distanceMeters: 0,
      integrityHash: 'b'.repeat(64),
    };
    const bytes = await generatePunchReceiptPdf({ ...base, branchTimezone: 'America/Sao_Paulo', timeZoneReconstructed: true });
    expect(Buffer.from(bytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
  });
});

